const DEFAULT_UNREADABLE_VISION_ERROR =
  "Aucun planning ni aucune liste de plats lisible n'a été détecté sur cette image."

function normalizeForGuard(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
}

const AI_ERROR_OR_REFUSAL_TEXT_PATTERNS: readonly RegExp[] = [
  // French refusals, apologies, unreadable responses & provider errors
  /\bdesolee?s?\b/,
  /\bje ne peux pas\b/,
  /\bje ne parviens pas\b/,
  /\bje n'arrive pas\b/,
  /\bje ne suis pas en mesure\b/,
  /\bimpossible d(?:'|e\s+)(?:lire|dechiffrer|analyser|extraire|identifier|reconnaitre|traiter|voir|trouver|comprendre)\b/,
  /\b(?:cette|l')\s*(?:image|photo)\s+ne\s+(?:contient|semble\s+pas\s+contenir|presente)\b/,
  /\b(?:l'|cette\s+)?(?:image|photo)\s+est\s+(?:trop\s+)?(?:floue?|illisible|sombre|vide|blanche|noire|corrompue)\b/,
  /\baucun(?:e)?\s+(?:repas|plat|recette|planning|texte|liste|menu)\b/,
  /\bquota\s+(?:ia|api|atteint|depasse|epuise)\b/,
  /\berreur\s+(?:lors|http|technique|d'analyse|d'extraction|de\s+lecture|interne|reseau|serveur)\b/,
  /\b(?:service|fournisseur)\s+ia\b/,
  /\bveuillez\s+(?:verifier|reessayer|fournir|saisir|envoyer|prendre|utiliser)\b/,
  /\ben\s+tant\s+qu'(?:ia|assistant|modele)\b/,

  // English refusals, apologies, unreadable responses & provider errors
  /\bi(?:'m|\s+am)\s+sorry\b/,
  /\bsorry,\s*i\b/,
  /\bi\s+(?:cannot|can't|could\s+not|couldn't)\b/,
  /\bunable\s+to\b/,
  /\bcannot\s+(?:read|extract|analyze|analyse|identify|recognize|recognise|process|see|decipher|find)\b/,
  /\bcan't\s+(?:read|extract|analyze|analyse|identify|recognize|recognise|process|see|decipher|find)\b/,
  /\bno\s+(?:meals?|recipes?|dishes?|planning|menu|text)\s+(?:found|detected|visible|readable|available|present)\b/,
  /\bdoes\s+not\s+contain\s+(?:any\s+)?(?:meals?|recipes?|dishes?|planning|menu|text)\b/,
  /\b(?:the\s+)?image\s+is\s+(?:too\s+)?(?:blurry|unreadable|illegible|dark|blank|empty|corrupted)\b/,
  /\bas\s+an\s+ai\b/,

  // HTTP / rate limit / technical failure signatures
  /\bhttp\s*[45]\d\d\b/,
  /\brate\s*limit(?:ed|ing)?\b/,
  /\btoo\s+many\s+requests\b/,
  /\bresource_exhausted\b/,
  /\bservice\s+unavailable\b/,
  /\binternal\s+server\s+error\b/,
  /\bbad\s+gateway\b/,
  /\bgateway\s+timeout\b/,
  /\bno_vision_key\b/,
]

const AI_ERROR_OR_REFUSAL_LINE_EXTRA_PATTERNS: readonly RegExp[] = [
  /\bonglet\s+texte\b/,
  /\bcle\s+(?:d')?api\b/,
  /\bapi\s*key\b/,
  /\breessayez\b/,
  /\bverifiez\s+la\s+nettete\b/,
  /\bnettete\s+de\s+(?:l'image|la\s+photo)\b/,
  /\b(?:erreur|error|status|code)\s*[:=]?\s*[45]\d\d\b/,
  /\b(?:gemini_api_key|openai_api_key|glm_api_key|cloudflare_api_token|cloudflare_account_id)\b/,
  /\baistudio\.google\.com\b/,
  /\b(?:please\s+(?:provide|upload|try\s+again|check|verify)|try\s+again\s+later)\b/,
  /\bmerci\s+de\s+(?:fournir|verifier|reessayer)\b/,
  /^(?:erreur|error)\s*[:\-–—]/,
]

export function isAiErrorOrRefusalText(text: string): boolean {
  const normalized = normalizeForGuard(text)
  if (!normalized) return false
  return AI_ERROR_OR_REFUSAL_TEXT_PATTERNS.some((pattern) => pattern.test(normalized))
}

export function isAiErrorOrRefusalLine(line: string): boolean {
  const normalized = normalizeForGuard(line)
  if (!normalized) return false
  if (AI_ERROR_OR_REFUSAL_TEXT_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true
  }
  return AI_ERROR_OR_REFUSAL_LINE_EXTRA_PATTERNS.some((pattern) => pattern.test(normalized))
}

export const PLANNING_OR_LIST_VISION_PROMPT = `Tu es un assistant culinaire français spécialisé dans la lecture d'images de plannings de repas hebdomadaires ET de simples listes de plats (note manuscrite, bloc-notes, menu, tableau d'idées sans jours ni liste d'ingrédients).

Analyse attentivement toute l'image jusqu'en bas et réponds UNIQUEMENT avec un objet JSON valide au format exact :
{"kind":"planning"|"list"|"unreadable","error":null,"lines":[],"dishes":[]}

Règles strictes :
- Si la photo représente un planning de repas avec des jours (et éventuellement midi/soir) :
  - Mets "kind": "planning", "error": null, "dishes": [].
  - Remplis "lines" avec une entrée par créneau dans l'ordre de la photo, au format strict "Jour midi : Plat" ou "Jour soir : Plat" (ex: "Samedi midi : Haricots verts / Poisson", "Samedi soir : Panini").
  - Sous chaque jour, la première ligne est le midi et la seconde le soir sauf indication contraire ; une ligne précédée d'un nouveau tiret est un autre créneau (ne fusionne jamais midi et soir).
  - Conserve les accompagnements sur la même ligne que le plat.
  - Transcris les restes comme "Reste" ou "Reste de [plat]".
  - Pour une case vide, illisible ou barrée, écris "non renseigné" : n'invente jamais de repas.
  - Si un jour apparaît une seconde fois en fin de photo, conserve ces lignes à la fin sans les fusionner avec le premier.
- Si la photo représente une simple liste de plats ou d'idées de repas (liste manuscrite ou imprimée, bloc-notes, menu sans jours de la semaine ni recette complète avec ingrédients) :
  - Mets "kind": "list", "error": null, "lines": [].
  - Remplis "dishes" avec chaque nom de plat lisible, tel qu'écrit en français, sans inventer de plats ni d'ingrédients.
- Si la photo est illisible, trop floue, trop sombre, vide, ou ne contient aucun planning ni aucune liste de plats :
  - Mets "kind": "unreadable", "error": "Courte explication claire en français", "lines": [], "dishes": [].
- N'écris JAMAIS de markdown, de commentaire, d'introduction ni d'excuse en dehors du JSON.`

export type PlanningOrListVisionResult =
  | { ok: true; kind: "planning"; lines: string[] }
  | { ok: true; kind: "list"; dishes: string[] }
  | { ok: true; kind: "raw"; text: string }
  | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stripMarkdownFences(rawText: string): string {
  const trimmed = rawText.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i)
  if (fenced) {
    return fenced[1].trim()
  }
  return trimmed.replace(/```(?:json)?/gi, "").trim()
}

function extractOutermostJsonObject(text: string): string | null {
  const firstBrace = text.indexOf("{")
  const lastBrace = text.lastIndexOf("}")
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null
  }
  return text.slice(firstBrace, lastBrace + 1)
}

function filterValidStringItems(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const items: string[] = []
  for (const entry of value) {
    if (typeof entry !== "string") continue
    const trimmed = entry.trim()
    if (!trimmed) continue
    if (isAiErrorOrRefusalLine(trimmed)) continue
    items.push(trimmed)
  }
  return items
}

export function parsePlanningOrListVisionResponse(rawText: string): PlanningOrListVisionResult {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: false, error: DEFAULT_UNREADABLE_VISION_ERROR }
  }

  const cleanedText = stripMarkdownFences(trimmed)
  const jsonSlice = extractOutermostJsonObject(cleanedText)

  if (jsonSlice) {
    let parsed: unknown
    let isValidJson = false
    try {
      parsed = JSON.parse(jsonSlice)
      isValidJson = true
    } catch {
      isValidJson = false
    }

    if (isValidJson) {
      if (!isRecord(parsed)) {
        return { ok: false, error: DEFAULT_UNREADABLE_VISION_ERROR }
      }

      const parsedError =
        typeof parsed.error === "string" && parsed.error.trim().length > 0
          ? parsed.error.trim()
          : undefined
      const kind = typeof parsed.kind === "string" ? parsed.kind.trim().toLowerCase() : undefined
      const lines = filterValidStringItems(parsed.lines)
      const dishes = filterValidStringItems(parsed.dishes)

      if (kind === "unreadable") {
        return { ok: false, error: parsedError || DEFAULT_UNREADABLE_VISION_ERROR }
      }

      if (kind === "planning") {
        if (lines.length > 0) {
          return { ok: true, kind: "planning", lines }
        }
        if (dishes.length > 0) {
          return { ok: true, kind: "list", dishes }
        }
        return { ok: false, error: parsedError || DEFAULT_UNREADABLE_VISION_ERROR }
      }

      if (kind === "list") {
        if (dishes.length > 0) {
          return { ok: true, kind: "list", dishes }
        }
        if (lines.length > 0) {
          return { ok: true, kind: "planning", lines }
        }
        return { ok: false, error: parsedError || DEFAULT_UNREADABLE_VISION_ERROR }
      }

      if (lines.length > 0) {
        return { ok: true, kind: "planning", lines }
      }
      if (dishes.length > 0) {
        return { ok: true, kind: "list", dishes }
      }
      return { ok: false, error: parsedError || DEFAULT_UNREADABLE_VISION_ERROR }
    }
  }

  if (isAiErrorOrRefusalText(trimmed)) {
    return { ok: false, error: DEFAULT_UNREADABLE_VISION_ERROR }
  }

  const safeLines = trimmed.split(/\r?\n/).filter((line) => !isAiErrorOrRefusalLine(line))
  const safeText = safeLines.join("\n").trim()
  if (!safeText) {
    return { ok: false, error: DEFAULT_UNREADABLE_VISION_ERROR }
  }

  return { ok: true, kind: "raw", text: safeText }
}
