# Local Jimmy LLM

Tiny on-device model that writes comment replies in your voice. The cloud studio stays the dashboard — this sidecar only suggests text for you to copy-paste.

## Setup (once)

1. Install [Ollama](https://ollama.com)
2. From the repo root:

```bash
ollama pull qwen2.5:0.5b
ollama create jimmy -f local/Modelfile
```

3. Paste your real posts/replies into `local/corpus/jimmy.md` (this is your training data for the prompt — RAG-style; no GPU fine-tune required)

## Sync replies into the studio

```bash
export STUDIO_URL=https://ce-studio.3ainewzealand.workers.dev
export STUDIO_TOKEN=your-studio-token   # same as Cloudflare STUDIO_TOKEN secret
npm run llm:sync
```

Then open **Studio → Replies**, copy, paste into Facebook, hit **I replied**.

## Optional: real fine-tune later

When you have hundreds of your own reply pairs, export them as JSONL and use Unsloth/MLX/llama.cpp to fine-tune a 0.5B–1.5B model, then `ollama create jimmy -f Modelfile` pointing `FROM` at that GGUF. Until then, corpus + Ollama is enough and costs $0.
