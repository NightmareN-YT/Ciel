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
- **Library:** three tabs. *Documents*: collections of your own files (PDF, Word, text, Markdown, code) the model can answer from. *Skills*: instructions (and scripts) the model follows for a kind of task, in the open SKILL.md format. *Files*: every file the model made or you attached, across all chats, with Open / Save as / Delete (deleting removes it from disk, so the model can't see it in any chat). See below.
- **Models:** *Installed*, *Browse and download*, and *Local API* (the OpenAI-compatible server other programs can use).
- **Settings:** Appearance, You and personas, Generation, Context, Engine, Agent.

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

## Agent: tools, workspace, skills

With tools on (Settings → Agent) the model can work with files, not only talk about them. Attach **any** file; it is saved in that chat's
private workspace folder (`<app data>/workspaces/<chat id>/` with `uploads/`, `work/`, `outputs/`) and the model opens it with tools.

- **Tools:** `list_files`, `read_file` (text, code, CSV, PDF and Word, in parts for long files), `write_file`, `edit_file`, `run_python`,
  `present_file` (shows a result with Open / Save as / Show in folder), `load_skill`, `search_library`, `install_skill`. File tools can
  only touch the chat's folder (paths and links that lead out are refused); skills are readable but not writable.
- **Running code:** `run_python` needs your approval each time (or "allow for this chat", or switch to automatic in Settings). It runs
  with a clean environment, no internet by default and a time limit. This is a best effort and **not a sandbox**: a program can do
  what you can. Document text and tool output are treated as data, not as instructions, but a model can still be fooled.
- **Python:** Ciel downloads its own (python-build-standalone, about 40 MB) into `<app data>/runtime` the first time it is needed. It
  starts empty. You can point it at your own Python (with pip) instead.
- **Skills:** a folder with `SKILL.md` (name, description, instructions), optional `scripts/` and an optional `requirements.txt`, in the
  open Agent Skills format. Skills start **unloaded**: the model only sees their names. *Loading* one (from Library → Skills, or the model
  asks and you approve) installs its `requirements.txt` into `<app data>/runtime/skill-packages/<skill>/` with
  `pip install --only-binary=:all: --target`, so skills never interfere with each other, a skill's script only sees its own libraries,
  and *Unload* deletes them. `requirements.txt` accepts only plain package names with version limits (no URLs, options or files), and
  only prebuilt wheels are installed, so no package build script runs. The model gets the instructions with `load_skill`; type
  `/skill-name` to force one. Yours live in `<app data>/skills/` (import a folder or zip, create, edit; one of yours replaces a built-in
  one with the same name); built-in skills ship in `skills/` (copied next to the app so scripts run as real files).
  Built in: `images`, `pdf`, `docx`, `spreadsheets`, `data-analysis`, `archives`, `qr-codes`, `pdf-tables`, `calendar-contacts`,
  and instruction-only `meeting-notes`, `summarize-long-documents`, `study-cards`, `resume-cover-letter`, `skill-creator`.
- **Context:** tools add about 1,500 tokens per request, so they switch off by themselves below a 6,144-token context. Old tool
  output is shortened after two turns, and a turn in progress is never cut in the middle of a tool call.
- **Context size** has no ceiling any more: type any number, or use *Auto-fit* (the most that keeps the whole model on your GPU) or
  *Model max* (what the model was trained for). Going past the trained length works but quality can drop.

## Library (RAG)

Create a library, add files or a folder, then pick it at the top of a chat. For each question Ciel finds the best-matching
passages and gives them to the model together with the file name and page, and the message shows which passages were used.

- **How it searches:** documents are cut into passages of about 1000 characters (PDF passages keep their page number). Search
  combines meaning (vectors from an embedding model) with exact words (BM25), then merges the two rankings. If the embedding
  model is unavailable it falls back to exact words and says so.
- **Embedding model:** a small GGUF model run by a second `llama-server` on the CPU, so the chat model keeps the GPU. The first time
  you add documents Ciel downloads one automatically (nomic-embed-text v1.5, about 150 MB). You can choose another under
  Models → Browse and download → Embedding models, then Installed → Use for Library. Changing it marks libraries "stale" until
  you re-index them (their vectors no longer match).
- **Storage:** plain files in `<app data>/libraries/<id>/` (`lib.json`, `chunks.json`, `vectors.bin`). No database. Unchanged files
  are skipped when you re-index; cancelling keeps the documents already finished.
- **Context budget:** the passages are limited to about a third of the context window.

## Local API

Settings → API turns on an OpenAI-compatible server (default `http://127.0.0.1:8420/v1`) so other programs can use your models and
libraries: `GET /v1/models`, `POST /v1/chat/completions` (streaming or not), `POST /v1/embeddings`, `GET /v1/libraries`,
`POST /v1/libraries/search`. Add `"library": "name"` to a chat request to answer from a library; the passages come back as
`ciel_sources`. Chats from other programs and from Ciel's own window take turns with the model.

- **Safe by default:** it listens on this computer only. With no API key, requests that come from a web page (an `Origin` header)
  or a foreign `Host` header are refused, so a website can't use your models or documents. Network access needs a key.
- **Thinking** is off for API requests unless you turn it on in Settings or send `"think": true`.
- Settings → API has copy-paste examples for JavaScript, Python and curl.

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
  rag.js rag-core.js embedder.js   Library: storage, indexing, search; chunking and ranking; the embedding server
  api.js           the local OpenAI-compatible API
  tools.js skills.js pyenv.js   the agent: workspace and tools, skills, the managed Python
src/        interface (React)
  App.jsx          sidebar, pages, job queue, theme
  Chat.jsx useChat.js Composer.jsx Message.jsx useAttachments.js compact.js context.js   chat
  ModelsPage.jsx Installed.jsx Browse.jsx Downloads.jsx jobs.js useJobs.js fit.js        models
  LibraryPage.jsx SkillsPage.jsx  Library and Skills pages   AgentSettings.jsx ContextSize.jsx        SettingsPage.jsx ApiSettings.jsx theme.js
scripts/    fetch-engine.js (build step)
tests/      npm test
```

## Tests

`npm test` runs the logic tests (fit rules, download queue, themes, context trimming, compaction, GGUF reader, layer planner,
chunking and ranking for the Library).
On Linux and macOS it also runs the engine tests, which use stand-ins for llama-server, nvidia-smi, GitHub and Hugging Face
(they are skipped on Windows); these also cover indexing real PDF and Word files and the local API. The screens themselves are not covered by automatic tests.
