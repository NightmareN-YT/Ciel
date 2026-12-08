# Ciel

Ciel runs local models with its own built-in engine (llama.cpp), so Ollama is optional.
Switch engines in Settings → Engine.

## Models page (sidebar → Models)

One page for everything about models, with two tabs:
- **Installed:** the engine, one-click setup, your models (use / load / unload / remove), add a .gguf file, import from Ollama
- **Browse and download:** live Hugging Face list with search, sort, refresh, load more; filters for size, fit
  ("can run on this PC", "fully on GPU"), vision and hide-installed
- A "can it run?" badge on every model and file, estimated from your GPU VRAM, RAM, context size and KV-cache type
  (about ±20%); each repo marks the best quant for your PC
- Your hardware and the models folder (folder picker, free disk space) are shown at the top; downloads are blocked when there is no room

**Downloads and tasks** run in a queue that lives above every page: they keep going when you leave the Models page, show a
progress chip in the sidebar from anywhere, can be cancelled (a cancelled download resumes where it stopped), and finished or
failed ones stay listed until you clear them. Ollama pulls use the same queue.

## Building the installer (engine comes prebuilt)

```
npm install
npm run dist          # downloads llama.cpp once (CUDA + Vulkan + CPU), bundles it, builds the installer
npm run dist:slim     # Vulkan + CPU only: a much smaller installer
```
`npm run fetch-engine` picks the newest llama.cpp *build* release (`bNNNN`) that has Windows files. llama.cpp's own `v1.x.y` releases have no binaries, so GitHub's "latest" can't be used. Pin one with `-- --tag=bNNNN`.
The engine ends up inside the installed app (`resources/engine`), so end users download nothing on first run.
`npm run fetch-engine` fetches it on its own (for `npm run dev`); it is skipped when already present.
Ciel picks CUDA on NVIDIA cards, and switches to Vulkan or CPU automatically if a backend doesn't start.

## Built-in engine

- **One-click setup:** Models → "Set up everything" (or the "Set up" button on the banner). It installs the engine for your GPU
  (falling back CUDA → Vulkan → CPU if a build does not run on your machine), imports your Ollama models or downloads a small
  model that fits your PC, then loads it to test it and selects it. If an imported model cannot be loaded, it downloads a working one.
- The engine download uses GitHub's release web page, not the rate-limited API, so shared or busy networks work.
- If a build was made without the engine, install it from Models → Install engine. Ciel then downloads the latest llama.cpp Windows build for your GPU
  (CUDA for NVIDIA ≈ 600 MB, Vulkan ≈ 50 MB, or CPU) into its app data folder. You can also point Settings at your own `llama-server.exe`.
- Add models by: Add .gguf file, Import from Ollama (reads your Ollama models folder, no re-download), or
  download from Hugging Face inside the app (resumable). Vision models also need their `mmproj` file (listed in the same repo).
- Models load on first use and unload after the "Keep loaded for" time. Settings: GPU layers, KV cache (q8_0 roughly halves
  context memory), models folder.
- Ollama models that use Ollama's newer engine may not load in llama.cpp; download a GGUF of the model instead.

A Windows desktop app (Electron + React) that wraps a local Ollama install.
All model traffic goes from the app's main process to Ollama (`http://127.0.0.1:11434` by default),
so there are no CORS problems and nothing leaves your machine.

## Run it

Requirements: Node.js 18+ and Ollama installed.

```
npm install
npm run dev        # development, with hot reload
npm run start      # build and run the production bundle
npm run dist       # build a Windows installer into ./release
```

## What's in this first version

- Streaming chat with a model picker (reads `/api/tags`)
- Thinking mode (`think: true`): live collapsible "Thinking… 4s" block that folds to "Thought for 12s",
  plus a "Skip thinking" button and a max-thinking-token limit that cuts runaway reasoning short that aborts and re-asks without thinking
- Identity profile (name, about you, reply style, rules), personas, and per-chat instructions,
  merged into one system message with a live preview and token estimate
- Models panel: installed list, load/unload, pull with progress, delete, info, create from a base model
- Context meter, tokens/sec, VRAM/RAM readout (VRAM needs `nvidia-smi`, which comes with NVIDIA drivers)
- Attach images (vision models only), PDF, Word (.docx), and text/code files: button, drag and drop, or paste.
  Images are shrunk to 1024 px; long files are truncated to fit the context window
- Chat history with search, delete, and Markdown export
- Start Ollama button and configurable server address

Data (settings and chats) is stored as JSON in `%APPDATA%/Ciel/data.json` (copied from the old `Ollama Shell` folder on first run).

## Context handling

- Each request is fitted into the context window: system prompt + summary + newest messages; the oldest are left out first,
  with a notice. Room is reserved for the reply and for thinking.
- Attachments are only re-sent for the turn they were added and one follow-up; after that they become short placeholders
- The token meter is an estimate that calibrates itself against Ollama's real prompt token counts
- Compact chat summarises older messages (manual button, or automatically at a chosen % of the available space).
  The messages stay visible but dimmed, and "Undo compaction" brings them back
- Tip: setting `OLLAMA_FLASH_ATTENTION=1` and `OLLAMA_KV_CACHE_TYPE=q8_0` (Windows environment variables, then restart
  Ollama) reduces memory per token, so a larger context can fit in 4 GB of VRAM

## Performance notes

- Streaming redraws at most once per frame; finished messages and rendered Markdown are memoised
- Settings and chats are saved in coalesced writes (and flushed on quit), not on every keystroke or token
- Status polling (Ollama, models, GPU/RAM) pauses while the window is minimised and only re-renders on visible changes

## Next steps

Local RAG (embeddings via `/api/embed`), tool calling, image input, SQLite storage,
system tray and global hotkey, persona import/export, side-by-side model comparison.
