// The models careerbot.dev recommends, and the one its web search for companies uses. Their own module so plans
// (plan.ts) and AI settings (aiSettings.ts) can both read them.

// A short list to pick the default from, for people who don't want to browse the whole catalog. Ids are OpenRouter's;
// prices come from the live catalog, so only the list itself can go stale.
export const RECOMMENDED: { id: string; description: string }[] = [
  { id: "deepseek/deepseek-v4.1-flash", description: "Low cost and quick. Handles everyday reading, sorting and screening well." },
  { id: "openai/gpt-6-luna", description: "The lowest cost here. Fine for most tasks." },
  { id: "google/gemini-3.8-flash", description: "In between: more careful than the low-cost models, still quick." },
  { id: "anthropic/claude-sonnet-5.5", description: "The strongest writer here, for resumes, letters and outreach. Costs several times more." },
];

// The model the web search for companies asks (webDiscovery.ts): it searches the web as it answers. CareerBot's own
// choice for that one step, not a setting, so it's allowed on CareerBot's key too.
export const WEB_SEARCH_MODEL = "perplexity/sonar-pro";
