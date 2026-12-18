// Central config for the Copilot agent. Change MODEL here to swap models.
// Calls go through the Lovable AI gateway (OpenAI-compatible chat completions),
// the same gateway the other AI edge functions use. Together.ai was dropped:
// its key was rejected from 2026-09-21 and Llama-3.3-70B-Instruct-Turbo was
// retired from Together serverless on 2026-10-22. The key is LOVABLE_API_KEY.
// NOTE: prefer models that start emitting content quickly; long private
// reasoning phases leave the chat UI on typing dots and look hung.
export const MODEL = "google/gemini-3-flash-preview";
export const AI_GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
export const MAX_INPUT_CHARS = 4000;
export const MAX_OUTPUT_TOKENS = 4096;
export const HISTORY_LIMIT = 30;
export const APP_NAME = "QuickApp";
