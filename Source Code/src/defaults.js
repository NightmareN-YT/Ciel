export const DEFAULTS = {
  theme: 'dark', // 'dark' | 'light' | 'custom'
  customColors: { bg: '#1b1626', text: '#ece7f5', accent: '#b48cff', think: '#e0b36a' },
  backend: 'auto', // GPU backend used when installing the built-in engine: auto | cuda | vulkan | cpu
  gpuLayers: 'auto', // 'auto' = best for this PC and model, each time a model loads; or a number
  vramGB: '', // manual VRAM for GPUs that can't be read automatically
  kvCache: 'f16', // f16 | q8_0 | q4_0 (smaller = more context in the same VRAM)
  modelsDir: '',
  enginePath: '',
  model: '',
  think: true,
  personaId: 'default',
  keepAlive: '5m',
  identity: { name: '', about: '', tone: '', rules: '' },
  personas: [
    { id: 'default', name: 'Default', prompt: '' },
    {
      id: 'coder',
      name: 'Coder',
      prompt: 'You are an expert software engineer. Give working code first, then a short explanation.',
    },
    {
      id: 'tutor',
      name: 'Tutor',
      prompt: 'You are a patient tutor. Explain step by step and check understanding with a short question.',
    },
  ],
  maxThinkTokens: 1500, // 0 = never cut thinking short
  answerReserve: 768, // tokens kept free for the reply
  autoCompact: true,
  compactAt: 80, // % of the available space that triggers auto-compact
  compactKeep: 4, // newest messages kept word for word
  compactWords: 150, // target summary length
  compactInstructions: '',
  ragTopK: 5, // passages from a library given to the model per question
  agent: true, // the model may use tools (files, Python, skills, libraries)
  codeApproval: 'ask', // 'ask' | 'auto'
  maxSteps: 12, // most tool steps for one message
  options: { temperature: 1.0, top_p: 0.95, top_k: 20, presence_penalty: 1.5, num_ctx: 4096 },
};

export const newChat = () => ({
  id: crypto.randomUUID(),
  title: 'New chat',
  note: '',
  messages: [],
  updated: Date.now(),
});
