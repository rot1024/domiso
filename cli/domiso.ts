// domiso CLI: turns a song into karaoke data for the domiso app.
//
//   pnpm cli <song> [--inst <instrumental>] [-o <dir>] [--title <title>] [--model <file>]
//   pnpm cli separate <song>      (step 1 alone, written as WAV)
//   pnpm cli record [--process]   (records what the computer plays; see cli/record.ts)
//
// 0. Cuts silence at the start and end of the song
// 1. Separates the vocals and the instrumental with an AI model (Stem Fission, or one of audio-separator's)
// 2. With --inst, aligns the official instrumental to the song and uses it as the backing track
// 3. Analyzes the vocals into semitone bars with the same code the app uses; with --lyrics, one for every syllable
// 4. Writes <title>.domiso.json; vocals, instrumental and the trimmed original as AAC (.m4a), or as WAV with --wav;
//    the guide melody as MIDI
import { spawnSync } from "node:child_process";
import { recordCommand } from "./record";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { morae, type Heard, type Lyrics } from "../src/karaoke/align-lyrics";
import { analyze, analyzeWithLyrics } from "../src/karaoke/analyze";
import { encodeWav, renderMelody } from "../src/karaoke/melody";
import { melodyToMidi } from "../src/karaoke/midi";
import { applyGrid } from "../src/karaoke/grid";
import { expressionsOf } from "../src/karaoke/expression";
import { findHarmony, harmonySpans, SIDES } from "../src/karaoke/harmony";
import { detectBeats } from "../src/karaoke/tempo";
import { soundRange } from "../src/karaoke/trim";
import { serializeSong, type Song, withDoubts } from "../src/karaoke/song";
import { alignmentLag } from "./align";

const ANALYSIS_RATE = 22050;
const ALIGN_RATE = 11025;
/** Everything else given as --model is a model of audio-separator. */
const DEFAULT_MODEL = "stem-fission";
/** With --separator alone. */
const DEFAULT_SEPARATOR_MODEL = "vocals_mel_band_roformer.ckpt";
const HERE = dirname(fileURLToPath(import.meta.url));
/** audio-separator from the uv project in cli/separator (installed on first use). */
const SEPARATOR_VIA_UV = [
  "uv",
  "run",
  "--quiet",
  "--project",
  join(HERE, "separator"),
  "audio-separator",
];

/** The command that runs a Python script of cli/<project> in its own uv environment. */
const viaUv = (project: string, script: string) => [
  "uv", "run", "--quiet", "--project", join(HERE, project), "python", "-X", "utf8", join(HERE, project, script),
];

const USAGE = `使い方: pnpm cli <曲の音声> [オプション]
       pnpm cli separate <曲の音声> [オプション]   声と伴奏に分けるだけ（詳しくは pnpm cli separate --help）
       pnpm cli record [オプション]   PC で再生している音を録音（詳しくは pnpm cli record --help）

  --inst <file>        公式のインスト音源。指定すると AI 分離のインストの代わりに伴奏として使う
  -o, --out <dir>      出力先（既定: ./<タイトル>）
  --title <title>      曲名（既定: 入力ファイル名）
  --lyrics <file>      歌詞（歌う 1 行を 1 行に書いたテキスト）。音節ごとの音符にして、歌詞を付ける
  --reading <file>     歌詞の読み（かな。行の並びは --lyrics と同じ）。省くと自動で付ける
  --ignore-quiet <dB>  歌の普段の大きさよりこれ以上小さい音を、歌とみなさない（既定: 歌詞があれば 5、なければ無効）
  --model <name>       分離のモデル。${DEFAULT_MODEL} か、audio-separator のモデルのファイル名（既定: ${DEFAULT_MODEL}）
  --model-dir <dir>    モデルの保存先（既定: ~/.cache/domiso/models）
  --separator <cmd>    audio-separator コマンド（既定: uv で cli/separator の環境から実行）。
                       --model を省くと ${DEFAULT_SEPARATOR_MODEL} を使う
  --wav                音声を AAC（.m4a）ではなく WAV で書き出す
  --bitrate <rate>     AAC のビットレート（既定: 192k）
  --no-trim            前後の無音をカットしない
  --grid <16|8|off>    音符を拍のマス目に合わせる細かさ（既定: 16 = 16分音符程度。off で声のとおり）。
                       歌詞があるときは、音符は歌った時刻のままで、拍の線だけを付ける
  -h, --help           このヘルプ`;

const SEPARATE_USAGE = `使い方: pnpm cli separate <曲の音声> [オプション]

声と伴奏に分けて、<曲名>.separated.vocals.wav と <曲名>.separated.inst.wav に書き出す。採譜はせず、前後の無音も残す。

  -o, --out <dir>      出力先（既定: ./<タイトル>）
  --title <title>      曲名（既定: 入力ファイル名）
  --model <name>       分離のモデル（pnpm cli --help を参照）
  --model-dir <dir>    モデルの保存先（既定: ~/.cache/domiso/models）
  --separator <cmd>    audio-separator コマンド。--model を省くと ${DEFAULT_SEPARATOR_MODEL} を使う
  -h, --help           このヘルプ`;
/** "wav" and "no-trim" ask for what it does anyway. */
const SEPARATE_OPTIONS = ["out", "title", "model", "model-dir", "separator", "wav", "no-trim", "help"];

/** With `only`, nothing but the separation. */
function main(argv: string[], only = false) {
  const { values, positionals, tokens } = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
    options: {
      inst: { type: "string" },
      out: { type: "string", short: "o" },
      title: { type: "string" },
      lyrics: { type: "string" },
      reading: { type: "string" },
      "ignore-quiet": { type: "string" },
      model: { type: "string" },
      "model-dir": { type: "string", default: join(homedir(), ".cache", "domiso", "models") },
      separator: { type: "string" },
      wav: { type: "boolean" },
      bitrate: { type: "string", default: "192k" },
      "no-trim": { type: "boolean" },
      grid: { type: "string", default: "16" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals.length !== 1) {
    console.log(only ? SEPARATE_USAGE : USAGE);
    process.exit(values.help ? 0 : 1);
  }
  const unused = only && tokens.find((t) => t.kind === "option" && !SEPARATE_OPTIONS.includes(t.name));
  if (unused && unused.kind === "option") fail(`separate では ${unused.rawName} は使えません`);

  const input = userPath(positionals[0]);
  if (!existsSync(input)) fail(`ファイルがありません: ${input}`);
  if (values.inst && !existsSync(userPath(values.inst))) fail(`ファイルがありません: ${values.inst}`);
  for (const f of [values.lyrics, values.reading]) {
    if (f && !existsSync(userPath(f))) fail(`ファイルがありません: ${f}`);
  }
  if (values.reading && !values.lyrics) fail("--reading は --lyrics と一緒に使ってください");
  if (values.grid !== "16" && values.grid !== "8" && values.grid !== "off") fail(`--grid は 16、8、off のどれかです: ${values.grid}`);
  const ignoreBelow = values["ignore-quiet"] === undefined ? undefined : Number(values["ignore-quiet"]);
  if (ignoreBelow !== undefined && !(ignoreBelow > 0)) fail(`--ignore-quiet は 0 より大きい数（dB）です: ${values["ignore-quiet"]}`);
  const model = values.model ?? (values.separator ? DEFAULT_SEPARATOR_MODEL : DEFAULT_MODEL);
  const fission = model === DEFAULT_MODEL;
  if (fission && values.separator) fail("--separator を使うときは、--model に audio-separator のモデルを指定してください");
  requireCommand("ffmpeg", ["-version"]);
  const separator = values.separator ? [values.separator] : SEPARATOR_VIA_UV;
  requireCommand(separator[0], ["--version"]);
  if (values.lyrics) requireCommand("uv", ["--version"]);

  const title = values.title ?? basename(input, extname(input));
  const outDir = userPath(values.out ?? title);
  const ext = values.wav ? "wav" : "m4a";
  const nameOf = (part: string) => `${title}.${part}.${ext}`;
  // Named apart from the files of a song made with --wav: those are trimmed, and its notes would no longer fit.
  const separated = [`${title}.separated.vocals.wav`, `${title}.separated.inst.wav`];
  const given = [input, ...(values.inst ? [userPath(values.inst)] : [])];
  for (const name of only ? separated : ["vocals", "inst", "original", "guide"].map(nameOf)) {
    if (given.includes(join(outDir, name))) fail(`元の音声を上書きしてしまいます: ${join(outDir, name)}（-o で別の出力先を指定してください）`);
  }
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "domiso-"));
  // fail() exits without going through the finally below.
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  const started = Date.now();

  try {
    // The reading comes first: when it is wrong, nobody should have to wait for the separation to know.
    let lyrics: Lyrics | undefined;
    let readingFile: string | undefined;
    if (values.lyrics) {
      step(values.reading ? "歌詞を読み込み中" : "歌詞に読みを付けています");
      ({ lyrics, readingFile } = readLyrics(userPath(values.lyrics), values.reading && userPath(values.reading), work, join(outDir, title)));
    }

    // 0. Silence. Everything after works on the trimmed song, so all outputs share one timeline.
    let source = input;
    let audioStart = 0;
    // Separated alone, the parts keep the length of the song, to be laid over it elsewhere.
    if (!only && !values["no-trim"]) {
      const mono = decodeMono(input, ALIGN_RATE, work);
      const total = mono.length / ALIGN_RATE;
      const { start, end } = soundRange(mono, ALIGN_RATE);
      if (start > 0.05 || total - end > 0.05) {
        step(`前後の無音をカット（前 ${start.toFixed(1)}秒・後ろ ${(total - end).toFixed(1)}秒）`);
        source = join(work, "trimmed.wav");
        run("ffmpeg", ["-y", "-v", "error", "-i", input, "-af", `atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS`, "-c:a", "pcm_f32le", source]);
        audioStart = start;
      }
    }

    // 1. Separation.
    step(`ボーカルを分離中（${model}）`);
    if (fission) {
      const wav = join(work, "song.wav");
      run("ffmpeg", ["-y", "-v", "error", "-i", source, "-vn", "-ac", "2", "-c:a", "pcm_f32le", wav]);
      const weights = join(values["model-dir"], "stem-fission");
      mkdirSync(weights, { recursive: true });
      const [cmd, ...args] = viaUv("stem-fission", "separate.py");
      run(cmd, [...args, weights, wav, join(work, "vocals.wav"), join(work, "inst.wav")]);
    } else {
      separate(separator, source, model, values["model-dir"], work, !!values.inst);
    }
    const vocalsWav = join(work, "vocals.wav");
    if (!existsSync(vocalsWav)) fail("分離結果のボーカルが見つかりません");

    let instWav = join(work, "inst.wav");
    if (only) {
      if (!existsSync(instWav)) fail("分離結果のインストが見つかりません");
      writeWav(vocalsWav, join(outDir, separated[0]));
      writeWav(instWav, join(outDir, separated[1]));
      console.log(`\n完了（${((Date.now() - started) / 1000).toFixed(0)}秒）: ${outDir}\n  ${separated.join("\n  ")}`);
      return;
    }

    // 2. Backing track.
    if (values.inst) {
      step("インストの位置を合わせています");
      instWav = alignInstrumental(userPath(values.inst), source, work);
    } else if (!existsSync(instWav)) {
      fail("分離結果のインストが見つかりません。--inst でインスト音源を指定してください");
    }

    // 3. Analysis, with the exact code the app runs.
    step("音程を解析中");
    const samples = decodeMono(vocalsWav, ANALYSIS_RATE, work);
    const heard = lyrics && hearPhonemes(vocalsWav, values["model-dir"], work);
    let sung: ReturnType<typeof analyzeWithLyrics> | undefined;
    try {
      if (lyrics && heard) sung = analyzeWithLyrics(samples, ANALYSIS_RATE, lyrics, heard, { ignoreBelow });
    } catch (e) {
      fail(`歌詞を歌声に当てはめられませんでした: ${(e as Error).message}`);
    }
    const result = sung ?? analyze(samples, ANALYSIS_RATE, { ignoreBelow });
    if (!result.notes.length) fail("声が見つかりませんでした");
    // The beat comes from the whole song: drums and bass mark it far more clearly than the voice.
    let tempo: Song["tempo"];
    if (values.grid !== "off") {
      step(sung ? "テンポを検出中" : "テンポを検出して、音符を拍に合わせています");
      const beats = detectBeats(decodeMono(source, ANALYSIS_RATE, work), ANALYSIS_RATE);
      const grid = applyGrid(result.notes, beats, samples.length / ANALYSIS_RATE, values.grid);
      if (grid) {
        if (sung) {
          // Cells would swallow syllables sung faster than the grid, and their lyrics with them.
          console.log(`  テンポ ${beats.bpm} BPM（音符は歌った時刻のまま）`);
        } else {
          console.log(`  テンポ ${beats.bpm} BPM・1拍を${grid.tempo.division}等分・音符 ${result.notes.length} → ${grid.notes.length} 個`);
          result.notes = grid.notes;
        }
        tempo = grid.tempo;
      } else {
        console.warn("  拍がはっきりしないので、音符は声のとおりにします");
      }
    }
    step("ハモリを探しています");
    result.notes = findHarmony(samples, ANALYSIS_RATE, result);

    // 4. Output.
    step("書き出し中");
    const writeAudio = (from: string, name: string, options?: string[]) =>
      values.wav ? writeWav(from, join(outDir, name)) : encodeAac(from, join(outDir, name), values.bitrate, options);
    const vocalsFile = nameOf("vocals");
    const instFile = nameOf("inst");
    const originalFile = nameOf("original");
    writeAudio(vocalsWav, vocalsFile);
    writeAudio(instWav, instFile);
    writeAudio(source, originalFile);
    const song: Song = {
      format: "domiso-karaoke",
      version: 1,
      title,
      audioName: basename(input),
      ...(audioStart ? { audioStart: Math.round(audioStart * 1000) / 1000 } : {}),
      vocalsFile,
      instFile,
      originalFile,
      duration: samples.length / ANALYSIS_RATE,
      hop: result.hop,
      offsetCents: result.offsetCents,
      ...(tempo ? { tempo } : {}),
      ...(sung ? { lyrics: sung.lines } : {}),
      notes: withDoubts(result.notes, sung?.doubts),
      contour: result.contour,
    };
    const jsonFile = `${title}.domiso.json`;
    writeFileSync(join(outDir, jsonFile), serializeSong(song, expressionsOf(song)));
    const midiFile = `${title}.guide.mid`;
    writeFileSync(join(outDir, midiFile), melodyToMidi(result.notes, title));
    // The audio version follows the recording's tuning, so it sits right against the backing track.
    const guideFile = nameOf("guide");
    const guideWav = join(work, "guide.wav");
    writeFileSync(guideWav, encodeWav(renderMelody(result.notes, 44100, song.duration, result.offsetCents), 44100));
    // In stereo: on a mono track of plain tones, ffmpeg's AAC encoder can go on forever at 192k.
    writeAudio(guideWav, guideFile, ["-ac", "2"]);

    const voiced = result.contour.filter((m) => m !== null).length * result.hop;
    console.log(`
完了（${((Date.now() - started) / 1000).toFixed(0)}秒）: ${outDir}
  ${jsonFile}  音符 ${result.notes.length} 個・声 ${voiced.toFixed(0)}秒 / ${song.duration.toFixed(0)}秒・全体のずれ ${result.offsetCents}¢
  ハモリ: ${harmonySpans(result.notes).map((s) => `${clock(s.start)}〜${clock(s.end)}（${SIDES[s.side]}）`).join("、") || "見つかりませんでした"}
  ${vocalsFile}
  ${instFile}${values.inst ? "（公式インスト）" : "（AI 分離）"}
  ${originalFile}（原曲。前後の無音だけカット）
  ${guideFile}（ガイドメロディの音声）
  ${midiFile}（ガイドメロディの MIDI。DAW などで使えます）
.domiso.json と .${ext} を、domiso のカラオケの「ファイルを開く」からまとめて選んでください（原曲は省いても構いません）。`);
    if (sung) reportDoubts(sung, readingFile);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** Separation by audio-separator. Model stems are named differently ("Instrumental" or "Other"); both become inst. */
function separate(separator: string[], source: string, model: string, modelDir: string, work: string, vocalsOnly: boolean) {
  const sepArgs = [
    source,
    "-m", model,
    "--model_file_dir", modelDir,
    "--output_dir", work,
    "--output_format", "WAV",
    "--custom_output_names", JSON.stringify({ Vocals: "vocals", Instrumental: "inst", Other: "inst" }),
  ];
  if (vocalsOnly) sepArgs.push("--single_stem", "Vocals");
  // The first run through uv installs the Python environment (PyTorch etc.), which takes a while.
  run(separator[0], [...separator.slice(1), ...sepArgs]);
}

/**
 * The lyrics line by line, without the empty ones, and how they are read: from `given`, or else found out and
 * written beside the output (`base`) to be corrected.
 */
function readLyrics(file: string, given: string | undefined, work: string, base: string): { lyrics: Lyrics; readingFile?: string } {
  const linesOf = (path: string) =>
    readFileSync(path, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const text = linesOf(file);
  if (!text.length) fail("歌詞が空です");
  let kana: string[];
  let readingFile: string | undefined;
  if (given) {
    kana = linesOf(given);
    if (kana.length !== text.length) fail(`歌詞は ${text.length} 行、読みは ${kana.length} 行です。行の数をそろえてください`);
  } else {
    const from = join(work, "lyrics.txt");
    const to = join(work, "reading.txt");
    writeFileSync(from, text.join("\n"));
    const [cmd, ...args] = viaUv("lyrics", "reading.py");
    run(cmd, [...args, from, to]);
    kana = readFileSync(to, "utf8").split(/\r?\n/);
    // Never over a reading that is there already: it may hold corrections.
    const written = kana.join("\n") + "\n";
    readingFile = `${base}.reading.txt`;
    for (let n = 2; existsSync(readingFile) && readFileSync(readingFile, "utf8") !== written; n++) readingFile = `${base}.reading.${n}.txt`;
    writeFileSync(readingFile, written);
  }
  const bad = kana.findIndex((l) => !morae(l).length);
  if (bad >= 0) fail(`歌詞の ${bad + 1} 行目を、かなで読めません: ${text[bad]}（${readingFile ? `${readingFile} を直して、--reading で渡してください` : given}）`);
  return { lyrics: { text, kana }, readingFile };
}

/** What a phoneme model hears in the vocals. */
function hearPhonemes(vocals: string, modelDir: string, work: string): Heard {
  step("歌声の音素を聞き取り中");
  const out = join(work, "heard.f32");
  const names = join(work, "names.json");
  const [cmd, ...args] = viaUv("lyrics", "phonemes.py");
  run(cmd, [...args, join(modelDir, "japanese-hubert-phoneme"), vocals, out, names]);
  const buf = readFileSync(out);
  return {
    names: JSON.parse(readFileSync(names, "utf8")),
    likely: new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)),
    stepSec: 0.02,
  };
}

/** Lists the lines with notes that may be wrong, so that they can be checked by ear. */
function reportDoubts(sung: ReturnType<typeof analyzeWithLyrics>, readingFile: string | undefined) {
  const at = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
  const rows = sung.lines.flatMap((l) => {
    const own = sung.doubts.filter(({ note }) => sung.notes[note].start >= l.start && sung.notes[note].start < l.end);
    const syllables = (why: string) => own.filter((d) => d.why === why).map((d) => sung.notes[d.note].lyric).join(" ");
    const parts = [["時刻", syllables("time")], ["音程", syllables("pitch")]].filter(([, s]) => s);
    return parts.length ? [`  ${at(l.start)} ${l.text}（${parts.map(([k, s]) => `${k}: ${s}`).join("、")}）`] : [];
  });
  if (rows.length) console.log(`\n自信のない音符がある行（聴いて確かめてください）:\n${rows.join("\n")}`);
  if (readingFile) console.log(`\n歌詞の読みは ${basename(readingFile)} に書きました。違っていたら直して、--reading で渡すとやり直せます。`);
}

/** Shifts the official instrumental so it lines up with the song, and trims/pads it to the same length. */
function alignInstrumental(inst: string, song: string, work: string): string {
  const a = decodeMono(song, ALIGN_RATE, work);
  const b = decodeMono(inst, ALIGN_RATE, work);
  const { lag, correlation } = alignmentLag(a, b);
  const sec = lag / ALIGN_RATE;
  console.log(`  ずれ ${(sec * 1000).toFixed(1)}ms・相関 ${correlation.toFixed(2)}`);
  if (correlation < 0.5) console.warn("  警告: 相関が低いので、別の音源かもしれません");
  const duration = a.length / ALIGN_RATE;
  // lag > 0: the instrumental starts later in the song, so delay it; lag < 0: cut its head.
  const shift = sec >= 0 ? `adelay=${Math.round(sec * 1000)}:all=1` : `atrim=start=${-sec}`;
  const out = join(work, "inst_aligned.wav");
  run("ffmpeg", ["-y", "-v", "error", "-i", inst, "-af", `${shift},asetpts=PTS-STARTPTS,apad,atrim=end=${duration}`, out]);
  return out;
}

/**
 * Resolves a path the user typed. `pnpm cli` runs in the package directory, so relative paths are taken
 * from where the command was started (INIT_CWD) instead.
 */
export function userPath(p: string): string {
  return resolve(process.env.INIT_CWD ?? process.cwd(), p);
}

function decodeMono(file: string, rate: number, work: string): Float32Array {
  const raw = join(work, "pcm.f32");
  run("ffmpeg", ["-y", "-v", "error", "-i", file, "-ac", "1", "-ar", String(rate), "-f", "f32le", raw]);
  const buf = readFileSync(raw);
  rmSync(raw, { force: true });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

function encodeAac(input: string, output: string, bitrate: string, options: string[] = []) {
  run("ffmpeg", ["-y", "-v", "error", "-i", input, ...options, "-c:a", "aac", "-b:a", bitrate, "-movflags", "+faststart", output]);
}

/** In 32-bit floats: a separated part can be louder than full scale, and would be clipped as integers. */
function writeWav(input: string, output: string) {
  run("ffmpeg", ["-y", "-v", "error", "-i", input, "-vn", "-c:a", "pcm_f32le", output]);
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail(`${cmd} を実行できません: ${r.error.message}`);
  if (r.status !== 0) {
    process.stderr.write(r.stdout ?? "");
    process.stderr.write(r.stderr ?? "");
    fail(`${cmd} が失敗しました（終了コード ${r.status}）`);
  }
}

function requireCommand(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error) {
    const hint =
      cmd === "ffmpeg"
        ? "ffmpeg をインストールしてください"
        : cmd === "uv"
          ? "uv をインストールしてください（https://docs.astral.sh/uv/）"
          : "--separator で指定したコマンドを確認してください";
    fail(`${cmd} が見つかりません。${hint}`);
  }
}

function step(text: string) {
  console.log(`▶ ${text}`);
}

function fail(message: string): never {
  console.error(`エラー: ${message}`);
  process.exit(1);
}

if (process.argv[2] === "record") {
  void recordCommand(process.argv.slice(3), userPath, (file, extra) => {
    // Run the regular pipeline in a fresh process, exactly as `pnpm cli <file>` would.
    const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1], file, ...extra], { stdio: "inherit" });
    process.exit(r.status ?? 1);
  });
} else if (process.argv[2] === "separate") {
  main(process.argv.slice(3), true);
} else {
  main(process.argv.slice(2));
}
