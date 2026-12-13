# Ciel

A Windows desktop app for running AI models on your own computer. It has its own built-in engine
(llama.cpp), so there is nothing else to install. Everything stays on your PC.

## Building the installer (the engine comes prebuilt)

```
npm install
npm run dist          # downloads llama.cpp once (CUDA + Vulkan + CPU), bundles it, builds the installer
npm run dist:slim     # Vulkan + CPU only: a much smaller installer
```

The engine ends up inside the installed app (`resources/engine`), so users download nothing on first run.
`npm run fetch-engine` fetches it on its own (for `npm run dev`); it is skipped when already present.
It picks the newest llama.cpp *build* release (`bNNNN`) that has Windows files. llama.cpp's own `v1.x.y`
releases have no binaries, so GitHub's "latest" can't be used. Pin one with `-- --tag=bNNNN`.

Ciel picks CUDA on NVIDIA cards, and switches to Vulkan or CPU automatically if a backend doesn't start.
Development: `npm run dev`. Requirements: Node.js 18+.

## Pages

- **Chat:** streaming replies, collapsible thinking, personas and an "about you" profile, attachments
  (images, PDF, Word, text and code), chat history with search and Markdown export, VRAM/RAM readout.
- **Models:** one page for everything about models.
  - **Installed:** the engine, one-click setup, your models (use, load, unload, remove), add a .gguf file.
  - **Browse and download:** live Hugging Face list with search, sort, refresh and filters (size, "can run on this PC",
    vision, hide installed). Every model and file gets a "can it run?" badge estimated from your VRAM, RAM, context size
    and KV cache (about ±20%), and each repo marks the best quant for your PC.
  - Your hardware and the models folder (folder picker, free disk space) are shown at the top.
- **Settings:** Appearance, You and personas, Generation, Context, Engine.

- **Conversation:** your messages on the right, the model's on the left (with a typing indicator while it loads or thinks).

**Back to chat:** the big button at the top of the Models and Settings pages, or press Esc.

## Appearance

Dark, Light, or Custom. Custom lets you pick the background, text, accent and thinking colors (with ready-made presets
and a warning when contrast is too low); the other shades are derived from them. The choice is applied before the first
paint, so there is no flash on startup.

## Downloads

Downloads and installs run in a queue above every page: they keep going when you leave the Models page, show a progress
card in the sidebar, can be cancelled (a cancelled download resumes where it stopped), and finished or failed ones stay
listed until you clear them.

## Context handling

- Each request is fitted into the context window (system prompt + summary + newest messages); the oldest messages are
  left out first, with a notice. Room is reserved for the reply and for thinking.
- Attachments are re-sent only for the turn they were added and one follow-up; after that they become short placeholders.
- The token meter calibrates itself against the engine's real prompt token counts.
- Compact chat summarises older messages (manual button, or automatically at a chosen % of the available space).
  The messages stay visible but dimmed, and "Undo compaction" brings them back.
- Tip: Settings → Engine → KV cache `q8_0` roughly halves context memory, so a larger context fits in 4 GB of VRAM.

## Auto GPU layers

Settings → Engine → GPU layers is **Auto** by default. Every time a model loads, Ciel measures the free VRAM, reads the model's
layer sizes and attention shape from its GGUF header, and puts as many layers on the GPU as fit together with the context
memory (KV cache) for the current context size and cache type. A model that is too big for the GPU still runs as fast as it can;
if everything fits, everything goes to the GPU. If the GPU runs out of memory anyway, Ciel retries with 15% less, up to twice.
Choose Manual to force a number. The Installed tab shows the result, for example "loaded, 30 of 36 layers on GPU (auto)".
When the GPU's memory can't be read (some AMD/Intel cards), set your VRAM on the Models page or Ciel requests all layers.

## Engine

Models load on first use and unload after the "Keep loaded for" time. Settings → Engine: GPU backend, GPU layers,
KV cache, models folder, or your own `llama-server.exe`. Models → Check for a newer engine downloads a newer build
(the GitHub release page is used, not the rate-limited API); "Use the built-in version" switches back.
If the engine isn't included in a build, Models → Set up everything installs it.

Data (settings and chats) is stored as JSON in `%APPDATA%/Ciel/data.json`.

## Project layout

```
electron/   main process
  main.js          window, saved data, wiring to the interface
  engine.js        puts the engine modules together
  env.js models.js huggingface.js system.js      paths, model list, downloads, hardware
  runtime.js       which engine build to use, the llama-server process, auto GPU layers
  gguf.js layers.js  GGUF header reader and the layer planner
  chat.js          chat requests and streaming
  install.js release.js  newer engine builds, GitHub release finder
  setup.js         one-click setup (also the automatic model choice)
src/        interface (React)
  App.jsx          sidebar, pages, job queue, theme
  Chat.jsx useChat.js Composer.jsx Message.jsx useAttachments.js compact.js context.js   chat
  ModelsPage.jsx Installed.jsx Browse.jsx Downloads.jsx jobs.js useJobs.js fit.js        models
  SettingsPage.jsx theme.js
scripts/    fetch-engine.js (build step)
tests/      npm test
```

## Tests

`npm test` runs the logic tests (fit rules, download queue, themes, context trimming, compaction, GGUF reader, layer planner).
On Linux and macOS it also runs the engine tests, which use stand-ins for llama-server, nvidia-smi, GitHub and Hugging Face
(they are skipped on Windows). The screens themselves are not covered by automatic tests.
