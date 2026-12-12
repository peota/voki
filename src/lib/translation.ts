export const WRITING_STYLES = [
  { value: "none", label: "None (neutral)" },
  { value: "casual", label: "Casual" },
  { value: "formal", label: "Formal" },
  { value: "professional", label: "Professional / Business" },
  { value: "friendly", label: "Friendly" },
  { value: "academic", label: "Academic" },
  { value: "concise", label: "Concise / Brief" },
  { value: "creative", label: "Creative" },
  { value: "custom", label: "Custom" },
] as const;

/** The instruction for each writing style (Rewrite mode and translation). */
export const STYLE_PROMPTS: Record<string, string> = {
  casual: "Use a casual, relaxed tone — like texting a friend.",
  formal: "Use a formal, polished tone suitable for official correspondence.",
  professional: "Use a professional, business-appropriate tone.",
  friendly: "Use a warm, friendly, and approachable tone.",
  academic: "Use an academic, precise tone with proper terminology.",
  concise: "Be as brief and concise as possible while preserving meaning.",
  creative: "Use a creative, expressive tone with vivid language.",
};

export const TARGET_LANGUAGES = [
  { value: "en", label: "English" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "pt", label: "Portuguese" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "zh", label: "Chinese" },
  { value: "ar", label: "Arabic" },
  { value: "he", label: "Hebrew" },
  { value: "ru", label: "Russian" },
  { value: "it", label: "Italian" },
  { value: "hi", label: "Hindi" },
  { value: "tr", label: "Turkish" },
  { value: "nl", label: "Dutch" },
  { value: "pl", label: "Polish" },
  { value: "uk", label: "Ukrainian" },
  { value: "th", label: "Thai" },
  { value: "vi", label: "Vietnamese" },
  { value: "sv", label: "Swedish" },
] as const;
