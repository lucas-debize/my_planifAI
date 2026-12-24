import { displayName, normalizeName } from "@/lib/ingredients"
import { STAPLE_MEALS } from "@/lib/ai/auto-planner"
import { isAiErrorOrRefusalLine, isAiErrorOrRefusalText } from "@/lib/ai/error-guard"
import { addDays } from "date-fns"
import { parseISODate, toISODate } from "@/lib/dates"

export type ExtractedIngredient = {
  name: string
  quantity?: string
  raw: string
}

export type ExtractedRecipe = {
  title: string
  ingredients: string[]
  detailedIngredients: ExtractedIngredient[]
  source?: "url" | "text" | "json-ld" | "image"
  isDefaultRecipe?: boolean
  recipeSource?: "ai" | "default" | "extracted" | "none"
  sourceGroupId?: string
  sourceGroupLabel?: string
  occurrences?: number
}

export type ExtractedMealBatch = {
  kind: "single" | "list"
  meals: ExtractedRecipe[]
  source?: "url" | "text" | "json-ld" | "image"
}

/**
 * Détecte et extrait la quantité éventuelle au début d'un ingrédient brut.
 */
export function extractIngredientQuantity(raw: string): string | undefined {
  let s = raw.trim().replace(/^(\d+[.)\]]\s*|[-*•+–—\s]+)/, "").trim()
  s = s.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim()

  const qtyMatch = s.match(
    /^((?:\d+(?:[.,/]\d+)?|une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|quelques|un\s+peu|un\s+demi|une\s+demie?)\s*(?:(?:cuill[eè]res?|c)\.?\s*à\s*(?:soupe|caf[eé]|[sc]\.?)|kilos?|kg|grammes?|g|litres?|l|centilitres?|cl|millilitres?|ml|cas|cac|pinc[eé]es?|poign[eé]es?|belles?|gousses?|bo[iî]tes?|tranches?|sachets?|morceaux?|brins?|feuilles?|verres?|tasses?|pots?|paquets?|tablettes?|gouttes?)|\d+(?:[.,/]\d+)?\s*(?:kg|g|l|cl|ml|cas|cac)?|\b(?:un\s+demi|une\s+demie?|un\s+peu)\b)/i
  )

  if (!qtyMatch) return undefined

  let q = qtyMatch[1].trim()
  q = q
    .replace(/^(?:un|une)\s+demie?\b/i, "1/2")
    .replace(/^une?\b/i, "1")
    .replace(/^deux\b/i, "2")
    .replace(/^trois\b/i, "3")
    .replace(/^quatre\b/i, "4")
    .replace(/^cinq\b/i, "5")
    .replace(/cuill[eè]res?\s*à\s*soupe/i, "c. à soupe")
    .replace(/cuill[eè]res?\s*à\s*caf[eé]/i, "c. à café")
  return q
}

/**
 * Découpe et extrait le nom nettoyé ainsi que la quantité.
 */
export function parseIngredientLine(raw: string): ExtractedIngredient[] {
  const item = cleanIngredientName(raw)
  if (!item) return []

  if (/^sel\s+et\s+poivre$/i.test(item)) {
    return [
      { name: "Sel", raw },
      { name: "Poivre", raw },
    ]
  }

  const quantity = extractIngredientQuantity(raw)
  return [{ name: item, quantity, raw }]
}

// Nettoyage d'une ligne d'ingrédient individuelle
export function cleanIngredientName(raw: string): string {
  let s = raw.trim()

  // 1. Enlever puces et numéros au début (- , * , 1. , etc.)
  s = s.replace(/^(\d+[.)\]]\s*|[-*•+–—\s]+)/, "").trim()

  // 2. Enlever parenthèses complètes (ex: "(environ 200g)", "(facultatif)")
  s = s.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim()

  // 3. Enlever quantités et unités au début
  // Nombres (ex: 2, 2.5, 200, 1/2) + unités courantes
  const unitRegex =
    /^((\d+([.,/]\d+)?|une?|deux|trois|quatre|quelques|un\s+peu|un\s+demi|une\s+demie?)\s*)?((cuill[eè]res?|c)\.?\s*à\s*(soupe|caf[eé]|[sc]\.?)|kilos?|kg|grammes?|g|litres?|l|centilitres?|cl|millilitres?|ml|cas|cac|pinc[eé]es?|poign[eé]es?|belles?|gousses?|bo[iî]tes?|tranches?|sachets?|morceaux?|brins?|feuilles?|verres?|tasses?|pots?|paquets?|tablettes?|gouttes?)\s+(d['’]|de\s+la\s+|de\s+l['’]|du\s+|des\s+|de\s+)?/i

  s = s.replace(unitRegex, "").trim()

  // Nombres isolés au début (ex: "3 carottes" -> "carottes", "2 tomates" -> "tomates")
  s = s.replace(/^\d+([.,/]\d+)?\s*(d['’]|de\s+la\s+|de\s+l['’]|du\s+|des\s+|de\s+)?/i, "").trim()

  // Expressions de quantité textuelle (ex: "un demi citron" -> "citron", "une pincée de sel" -> "sel")
  s = s.replace(
    /^(un\s+demi|une\s+demie?|un\s+peu\s+de|quelques|une?|deux|trois|quatre)\s+(d['’]|de\s+la\s+|de\s+l['’]|du\s+|des\s+|de\s+)?/i,
    ""
  ).trim()

  // 4. Enlever prépositions résiduelles au début
  s = s.replace(/^(d['’]|de\s+la\s+|de\s+l['’]|du\s+|des\s+|de\s+)/i, "").trim()

  // 5. Enlever les qualificatifs culinaires fréquents
  // En fin de chaîne ou après virgule (ex: "oignon, émincé" -> "oignon")
  if (s.includes(",")) {
    const parts = s.split(",")
    // Garder le premier segment si le second est juste un état de découpe
    const prepWords = /hach[eé]|coup[eé]|[eé]minc[eé]|r[aâ]p[eé]|fondu|[eé]goutt[eé]|frais|m[uû]r|ti[eè]de|moulu|dor[eé]|pel[eé]|cuit|au\s+choix/i
    if (parts.length > 1 && prepWords.test(parts[1])) {
      s = parts[0].trim()
    }
  }

  // Mots de préparation en fin de mot (ex: "ail haché" -> "ail", "gruyère râpé" -> "gruyère")
  s = s.replace(
    /\s+(bien\s+)?(hach[eé]e?s?|coup[eé]e?s?|[eé]minc[eé]e?s?|r[aâ]p[eé]e?s?|fondu|cuite?s?|dor[eé]e?s?|pel[eé]e?s?|[eé]goutt[eé]e?s?|moulu|concass[eé]e?s?|m[uû]re?s?)(\s+(en\s+d[eé]s|en\s+rondelles|en\s+morceaux|en\s+lani[eè]res))?$/i,
    ""
  ).trim()
  // Enlever les adjectifs frais/fraîche sauf pour les composés comme crème fraîche ou pâte fraîche
  if (!/^(cr[eè]me|p[aâ]te)\s+fra[iî]che/i.test(s)) {
    s = s.replace(/\s+(bien\s+)?(fra[iî]che?s?|frais)$/i, "").trim()
  }
  s = s.replace(/[.,;:]+$/, "").trim()

  if (s.length < 2) return ""

  // Si le mot est "sel et poivre", séparer n'est pas nécessaire ou géré
  // Capitalisation propre
  return displayName(s.charAt(0).toUpperCase() + s.slice(1))
}

/**
 * Quantité usuelle par défaut selon le type d'ingrédient.
 */
function getTypicalQuantity(norm: string): string {
  if (
    norm.includes("lasagne") ||
    norm.includes("pates") ||
    norm.includes("spaghetti") ||
    norm.includes("coquillette") ||
    norm.includes("tagliatelle") ||
    norm.includes("nouille")
  ) {
    return "400g"
  }
  if (
    norm.includes("riz") ||
    norm.includes("semoule") ||
    norm.includes("lentille") ||
    norm.includes("quinoa") ||
    norm.includes("feculent")
  ) {
    return "300g"
  }
  if (norm.includes("boeuf hache") || norm.includes("viande hachee")) return "400g"
  if (norm.includes("steak hache")) return "2"
  if (
    norm.includes("poulet") ||
    norm.includes("dinde") ||
    norm.includes("porc") ||
    norm.includes("veau") ||
    norm.includes("saumon") ||
    norm.includes("cabillaud") ||
    norm.includes("colin") ||
    norm.includes("poisson") ||
    norm.includes("crevette")
  ) {
    return "400g"
  }
  if (norm.includes("lardon") || norm.includes("jambon")) return "150g"
  if (
    norm.includes("pate brisee") ||
    norm.includes("pate feuilletee") ||
    norm.includes("pate a pizza") ||
    norm.includes("salade") ||
    norm.includes("laitue")
  ) {
    return "1"
  }
  if (norm.includes("oeuf")) return "3"
  if (norm.includes("creme") || norm.includes("lait de coco")) return "20cl"
  if (norm.includes("sauce tomate") || norm.includes("coulis de tomate")) return "300g"
  if (norm.includes("lait")) return "25cl"
  if (norm.includes("beurre")) return "25g"
  if (
    norm.includes("fromage") ||
    norm.includes("emmental") ||
    norm.includes("mozzarella") ||
    norm.includes("parmesan") ||
    norm.includes("chevre") ||
    norm.includes("feta") ||
    norm.includes("cheddar")
  ) {
    return "100g"
  }
  if (norm.includes("pomme de terre") || norm.includes("legume")) return "400g"
  if (
    norm.includes("carotte") ||
    norm.includes("poireau") ||
    norm.includes("tomate") ||
    norm.includes("courgette") ||
    norm.includes("aubergine") ||
    norm.includes("poivron")
  ) {
    return "2"
  }
  if (norm.includes("oignon")) return "1"
  if (norm.includes("ail")) return "1 gousse"
  if (
    norm.includes("huile") ||
    norm.includes("vinaigre") ||
    norm.includes("vinaigrette") ||
    norm.includes("sauce soja") ||
    norm.includes("moutarde") ||
    norm.includes("miel")
  ) {
    return "2 c. à soupe"
  }
  if (norm.includes("pain")) return "4 tranches"
  return "200g"
}

function toExtractedIngredient(name: string, quantity?: string): ExtractedIngredient {
  const norm = normalizeName(name)
  const qty = quantity ?? getTypicalQuantity(norm)
  const dName = displayName(name)
  return {
    name: dName,
    quantity: qty,
    raw: qty ? `${qty} ${dName}` : dName,
  }
}

const CLASSIC_DISH_RECIPES: {
  keywords: string[]
  ingredients: { name: string; quantity?: string }[]
}[] = [
  {
    keywords: ["lasagne"],
    ingredients: [
      { name: "Pâtes à lasagnes", quantity: "300g" },
      { name: "Boeuf haché", quantity: "400g" },
      { name: "Sauce tomate", quantity: "400g" },
      { name: "Oignon", quantity: "1" },
      { name: "Emmental râpé", quantity: "100g" },
    ],
  },
  {
    keywords: ["quiche lorraine"],
    ingredients: [
      { name: "Pâte brisée", quantity: "1" },
      { name: "Lardons", quantity: "200g" },
      { name: "Oeufs", quantity: "3" },
      { name: "Crème fraîche", quantity: "20cl" },
    ],
  },
  {
    keywords: ["steak hache pure", "steak pure", "steak hache et pure"],
    ingredients: [
      { name: "Steak haché", quantity: "2" },
      { name: "Pommes de terre", quantity: "500g" },
      { name: "Lait", quantity: "20cl" },
      { name: "Beurre", quantity: "30g" },
      { name: "Salade verte", quantity: "1" },
    ],
  },
  {
    keywords: ["pates au pesto", "pate au pesto"],
    ingredients: [
      { name: "Pâtes", quantity: "400g" },
      { name: "Pesto", quantity: "1 pot" },
      { name: "Tomates cerises", quantity: "200g" },
      { name: "Parmesan", quantity: "50g" },
    ],
  },
  {
    keywords: ["poulet roti"],
    ingredients: [
      { name: "Poulet", quantity: "1" },
      { name: "Pommes de terre", quantity: "400g" },
      { name: "Haricots verts", quantity: "300g" },
      { name: "Ail", quantity: "2 gousses" },
      { name: "Beurre", quantity: "30g" },
    ],
  },
  {
    keywords: ["chevre chaud"],
    ingredients: [
      { name: "Fromage de chèvre", quantity: "150g" },
      { name: "Salade", quantity: "1" },
      { name: "Pain complet", quantity: "4 tranches" },
      { name: "Noix", quantity: "50g" },
      { name: "Miel", quantity: "2 c. à soupe" },
      { name: "Huile d'olive", quantity: "2 c. à soupe" },
    ],
  },
  {
    keywords: ["pizza"],
    ingredients: [
      { name: "Pâte à pizza", quantity: "1" },
      { name: "Sauce tomate", quantity: "200g" },
      { name: "Mozzarella", quantity: "150g" },
      { name: "Jambon", quantity: "150g" },
      { name: "Champignons", quantity: "100g" },
    ],
  },
  {
    keywords: ["carbonara"],
    ingredients: [
      { name: "Pâtes", quantity: "400g" },
      { name: "Lardons", quantity: "200g" },
      { name: "Oeufs", quantity: "3" },
      { name: "Parmesan", quantity: "60g" },
    ],
  },
  {
    keywords: ["bolognaise", "bolognese"],
    ingredients: [
      { name: "Spaghetti", quantity: "400g" },
      { name: "Boeuf haché", quantity: "400g" },
      { name: "Sauce tomate", quantity: "300g" },
      { name: "Oignon", quantity: "1" },
      { name: "Parmesan", quantity: "50g" },
    ],
  },
  {
    keywords: ["chili con carne"],
    ingredients: [
      { name: "Boeuf haché", quantity: "400g" },
      { name: "Haricots rouges", quantity: "250g" },
      { name: "Coulis de tomate", quantity: "300g" },
      { name: "Oignon", quantity: "1" },
      { name: "Maïs", quantity: "150g" },
      { name: "Riz", quantity: "200g" },
    ],
  },
  {
    keywords: ["burger"],
    ingredients: [
      { name: "Pains burger", quantity: "2" },
      { name: "Steak haché", quantity: "2" },
      { name: "Cheddar", quantity: "2 tranches" },
      { name: "Tomates", quantity: "1" },
      { name: "Salade", quantity: "quelques feuilles" },
    ],
  },
  {
    keywords: ["dahl", "dal"],
    ingredients: [
      { name: "Lentilles corail", quantity: "300g" },
      { name: "Coulis de tomate", quantity: "200g" },
      { name: "Lait de coco", quantity: "20cl" },
      { name: "Curry", quantity: "1 c. à café" },
      { name: "Riz", quantity: "200g" },
    ],
  },
  {
    keywords: ["risotto"],
    ingredients: [
      { name: "Riz arborio", quantity: "300g" },
      { name: "Champignons", quantity: "250g" },
      { name: "Parmesan", quantity: "60g" },
      { name: "Oignon", quantity: "1" },
      { name: "Bouillon de légumes", quantity: "1 cube" },
    ],
  },
  {
    keywords: ["gratin dauphinois"],
    ingredients: [
      { name: "Pommes de terre", quantity: "600g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Lait", quantity: "20cl" },
      { name: "Ail", quantity: "1 gousse" },
      { name: "Muscade", quantity: "1 pincée" },
    ],
  },
  {
    keywords: ["salade nicoise"],
    ingredients: [
      { name: "Thon en boîte", quantity: "1 boîte" },
      { name: "Oeufs", quantity: "2" },
      { name: "Haricots verts", quantity: "200g" },
      { name: "Tomates", quantity: "2" },
      { name: "Pommes de terre", quantity: "200g" },
      { name: "Olives", quantity: "50g" },
    ],
  },
  {
    keywords: ["salade cesar"],
    ingredients: [
      { name: "Poulet", quantity: "300g" },
      { name: "Laitue", quantity: "1" },
      { name: "Parmesan", quantity: "50g" },
      { name: "Croûtons", quantity: "50g" },
      { name: "Oeufs", quantity: "2" },
    ],
  },
  {
    keywords: ["croque monsieur"],
    ingredients: [
      { name: "Pain de mie", quantity: "8 tranches" },
      { name: "Jambon", quantity: "4 tranches" },
      { name: "Emmental râpé", quantity: "100g" },
      { name: "Beurre", quantity: "30g" },
    ],
  },
  {
    keywords: ["ratatouille"],
    ingredients: [
      { name: "Courgettes", quantity: "2" },
      { name: "Aubergines", quantity: "1" },
      { name: "Poivrons", quantity: "2" },
      { name: "Tomates", quantity: "3" },
      { name: "Oignon", quantity: "1" },
      { name: "Huile d'olive", quantity: "2 c. à soupe" },
    ],
  },
  {
    keywords: ["soupe de legumes", "veloute de legumes", "potage de legumes"],
    ingredients: [
      { name: "Carottes", quantity: "3" },
      { name: "Poireaux", quantity: "2" },
      { name: "Pommes de terre", quantity: "2" },
      { name: "Courgettes", quantity: "1" },
      { name: "Bouillon de légumes", quantity: "1 cube" },
    ],
  },
  {
    keywords: ["hachis parmentier", "hachi parmentier"],
    ingredients: [
      { name: "Boeuf haché", quantity: "400g" },
      { name: "Pommes de terre", quantity: "800g" },
      { name: "Oignon", quantity: "1" },
      { name: "Lait", quantity: "15cl" },
      { name: "Beurre", quantity: "40g" },
      { name: "Emmental râpé", quantity: "80g" },
    ],
  },
  {
    keywords: ["tacos"],
    ingredients: [
      { name: "Galettes tortillas", quantity: "4" },
      { name: "Viande hachée", quantity: "400g" },
      { name: "Frites", quantity: "300g" },
      { name: "Sauce fromagère", quantity: "15cl" },
      { name: "Emmental râpé", quantity: "80g" },
    ],
  },
  {
    keywords: ["boeuf bourguignon"],
    ingredients: [
      { name: "Boeuf à braiser", quantity: "800g" },
      { name: "Carottes", quantity: "3" },
      { name: "Oignon", quantity: "2" },
      { name: "Lardons", quantity: "150g" },
      { name: "Champignons", quantity: "200g" },
      { name: "Vin rouge", quantity: "50cl" },
    ],
  },
  {
    keywords: ["bourguignon porc", "porc bourguignon"],
    ingredients: [
      { name: "Sauté de porc", quantity: "800g" },
      { name: "Carottes", quantity: "3" },
      { name: "Oignon", quantity: "2" },
      { name: "Lardons", quantity: "150g" },
      { name: "Champignons", quantity: "200g" },
      { name: "Vin rouge", quantity: "40cl" },
    ],
  },
  {
    keywords: ["tartiflette"],
    ingredients: [
      { name: "Pommes de terre", quantity: "800g" },
      { name: "Reblochon", quantity: "1" },
      { name: "Lardons", quantity: "200g" },
      { name: "Oignon", quantity: "2" },
      { name: "Crème fraîche", quantity: "10cl" },
    ],
  },
  {
    keywords: ["rougail saucisse"],
    ingredients: [
      { name: "Saucisses fumées", quantity: "4" },
      { name: "Tomates concassées", quantity: "400g" },
      { name: "Oignon", quantity: "2" },
      { name: "Ail", quantity: "2 gousses" },
      { name: "Riz", quantity: "300g" },
    ],
  },
  {
    keywords: ["panini"],
    ingredients: [
      { name: "Pains panini", quantity: "4" },
      { name: "Jambon", quantity: "4 tranches" },
      { name: "Mozzarella", quantity: "200g" },
      { name: "Tomates", quantity: "2" },
    ],
  },
  {
    keywords: ["nems"],
    ingredients: [
      { name: "Nems", quantity: "8" },
      { name: "Salade verte", quantity: "1" },
      { name: "Menthe fraîche", quantity: "1 bouquet" },
      { name: "Sauce nuoc-mâm", quantity: "4 c. à soupe" },
    ],
  },
  {
    keywords: ["riz cantonais"],
    ingredients: [
      { name: "Riz", quantity: "300g" },
      { name: "Petits pois", quantity: "150g" },
      { name: "Jambon", quantity: "150g" },
      { name: "Oeufs", quantity: "3" },
      { name: "Sauce soja", quantity: "2 c. à soupe" },
    ],
  },
  {
    keywords: ["gnocchi lardons", "gnocci lardons"],
    ingredients: [
      { name: "Gnocchi", quantity: "500g" },
      { name: "Lardons", quantity: "200g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Parmesan", quantity: "60g" },
    ],
  },
  {
    keywords: ["quiche aux poireaux", "quiche poireaux"],
    ingredients: [
      { name: "Pâte brisée", quantity: "1" },
      { name: "Poireaux", quantity: "3" },
      { name: "Oeufs", quantity: "3" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Emmental râpé", quantity: "80g" },
    ],
  },
  {
    keywords: ["tarte aux poireaux"],
    ingredients: [
      { name: "Pâte brisée", quantity: "1" },
      { name: "Poireaux", quantity: "3" },
      { name: "Oeufs", quantity: "3" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Fromage de chèvre", quantity: "150g" },
    ],
  },
  {
    keywords: ["tarte au thon"],
    ingredients: [
      { name: "Pâte brisée", quantity: "1" },
      { name: "Thon en boîte", quantity: "2 boîtes" },
      { name: "Tomates", quantity: "3" },
      { name: "Moutarde", quantity: "2 c. à soupe" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Emmental râpé", quantity: "80g" },
    ],
  },
  {
    keywords: ["omelette"],
    ingredients: [
      { name: "Oeufs", quantity: "6" },
      { name: "Beurre", quantity: "20g" },
      { name: "Emmental râpé", quantity: "60g" },
      { name: "Ciboulette", quantity: "1 bouquet" },
    ],
  },
  {
    keywords: ["steak frites"],
    ingredients: [
      { name: "Steak", quantity: "4" },
      { name: "Pommes de terre", quantity: "600g" },
      { name: "Beurre", quantity: "20g" },
      { name: "Salade verte", quantity: "1" },
    ],
  },
  {
    keywords: ["sandwich au thon", "sandwich thon", "sand thon"],
    ingredients: [
      { name: "Pain baguette", quantity: "1" },
      { name: "Thon en boîte", quantity: "1 boîte" },
      { name: "Mayonnaise", quantity: "2 c. à soupe" },
      { name: "Tomates", quantity: "1" },
      { name: "Salade verte", quantity: "quelques feuilles" },
    ],
  },
  {
    keywords: ["pates puttanesca", "pate puttanesque", "pate partanesque", "puttanesca"],
    ingredients: [
      { name: "Spaghetti", quantity: "400g" },
      { name: "Tomates concassées", quantity: "400g" },
      { name: "Olives noires", quantity: "80g" },
      { name: "Câpres", quantity: "2 c. à soupe" },
      { name: "Anchois", quantity: "6 filets" },
      { name: "Ail", quantity: "2 gousses" },
    ],
  },
  {
    keywords: ["couscous"],
    ingredients: [
      { name: "Semoule de couscous", quantity: "400g" },
      { name: "Merguez", quantity: "4" },
      { name: "Poulet", quantity: "400g" },
      { name: "Pois chiches", quantity: "250g" },
      { name: "Carottes", quantity: "3" },
      { name: "Courgettes", quantity: "2" },
    ],
  },
  {
    keywords: ["blanquette"],
    ingredients: [
      { name: "Veau", quantity: "800g" },
      { name: "Carottes", quantity: "3" },
      { name: "Champignons", quantity: "200g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Riz", quantity: "300g" },
    ],
  },
  {
    keywords: ["raclette"],
    ingredients: [
      { name: "Fromage à raclette", quantity: "600g" },
      { name: "Pommes de terre", quantity: "800g" },
      { name: "Charcuterie", quantity: "300g" },
      { name: "Cornichons", quantity: "1 bocal" },
      { name: "Salade verte", quantity: "1" },
    ],
  },
  {
    keywords: ["fajitas"],
    ingredients: [
      { name: "Tortillas", quantity: "8" },
      { name: "Poulet", quantity: "400g" },
      { name: "Poivrons", quantity: "2" },
      { name: "Oignon", quantity: "1" },
      { name: "Épices fajitas", quantity: "1 sachet" },
      { name: "Crème fraîche", quantity: "15cl" },
    ],
  },
  {
    keywords: ["saute de porc"],
    ingredients: [
      { name: "Sauté de porc", quantity: "600g" },
      { name: "Carottes", quantity: "3" },
      { name: "Oignon", quantity: "1" },
      { name: "Champignons", quantity: "200g" },
      { name: "Crème fraîche", quantity: "15cl" },
    ],
  },
  {
    keywords: ["gratin de pates"],
    ingredients: [
      { name: "Pâtes", quantity: "400g" },
      { name: "Jambon", quantity: "200g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Emmental râpé", quantity: "120g" },
    ],
  },
  {
    keywords: ["poulet curry", "poulet au curry"],
    ingredients: [
      { name: "Poulet", quantity: "500g" },
      { name: "Lait de coco", quantity: "20cl" },
      { name: "Curry", quantity: "2 c. à café" },
      { name: "Oignon", quantity: "1" },
      { name: "Riz", quantity: "300g" },
    ],
  },
  {
    keywords: ["pates saumon", "pates au saumon"],
    ingredients: [
      { name: "Pâtes", quantity: "400g" },
      { name: "Saumon fumé", quantity: "200g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Citron", quantity: "1" },
    ],
  },
  {
    keywords: ["endives au jambon"],
    ingredients: [
      { name: "Endives", quantity: "4" },
      { name: "Jambon", quantity: "4 tranches" },
      { name: "Lait", quantity: "40cl" },
      { name: "Beurre", quantity: "30g" },
      { name: "Farine", quantity: "30g" },
      { name: "Emmental râpé", quantity: "100g" },
    ],
  },
  {
    keywords: ["taboule"],
    ingredients: [
      { name: "Semoule", quantity: "250g" },
      { name: "Tomates", quantity: "3" },
      { name: "Concombre", quantity: "1" },
      { name: "Citron", quantity: "2" },
      { name: "Menthe fraîche", quantity: "1 bouquet" },
      { name: "Huile d'olive", quantity: "3 c. à soupe" },
    ],
  },
  {
    keywords: ["roti de boeuf"],
    ingredients: [
      { name: "Rôti de boeuf", quantity: "800g" },
      { name: "Beurre", quantity: "30g" },
      { name: "Ail", quantity: "2 gousses" },
      { name: "Pommes de terre", quantity: "600g" },
    ],
  },
  {
    keywords: ["roti de porc"],
    ingredients: [
      { name: "Rôti de porc", quantity: "800g" },
      { name: "Oignon", quantity: "2" },
      { name: "Ail", quantity: "2 gousses" },
      { name: "Pommes de terre", quantity: "600g" },
    ],
  },
  {
    keywords: ["bouchees a la reine"],
    ingredients: [
      { name: "Croûtes feuilletées", quantity: "4" },
      { name: "Poulet", quantity: "300g" },
      { name: "Champignons", quantity: "200g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Quenelles", quantity: "4" },
    ],
  },
  {
    keywords: ["salade composee"],
    ingredients: [
      { name: "Salade verte", quantity: "1" },
      { name: "Tomates", quantity: "2" },
      { name: "Concombre", quantity: "1" },
      { name: "Maïs", quantity: "150g" },
      { name: "Oeufs", quantity: "2" },
      { name: "Vinaigrette", quantity: "3 c. à soupe" },
    ],
  },
  {
    keywords: ["salade verte"],
    ingredients: [
      { name: "Salade verte", quantity: "1" },
      { name: "Huile d'olive", quantity: "2 c. à soupe" },
      { name: "Vinaigre", quantity: "1 c. à soupe" },
      { name: "Moutarde", quantity: "1 c. à café" },
    ],
  },
  {
    keywords: ["haricots verts", "haricot vert"],
    ingredients: [
      { name: "Haricots verts", quantity: "400g" },
      { name: "Beurre", quantity: "20g" },
      { name: "Ail", quantity: "1 gousse" },
    ],
  },
  {
    keywords: ["brocoli"],
    ingredients: [
      { name: "Brocoli", quantity: "1" },
      { name: "Beurre", quantity: "20g" },
      { name: "Citron", quantity: "1/2" },
    ],
  },
  {
    keywords: ["chou fleur", "choux fleur"],
    ingredients: [
      { name: "Chou-fleur", quantity: "1" },
      { name: "Beurre", quantity: "25g" },
      { name: "Crème fraîche", quantity: "15cl" },
    ],
  },
  {
    keywords: ["pommes noisettes", "pomme noisette"],
    ingredients: [
      { name: "Pommes noisettes", quantity: "500g" },
    ],
  },
  {
    keywords: ["poisson pane"],
    ingredients: [
      { name: "Poisson pané", quantity: "4 filets" },
      { name: "Citron", quantity: "1" },
    ],
  },
  {
    keywords: ["beignets de calmar", "beignet de calmar", "beignet calmar"],
    ingredients: [
      { name: "Beignets de calmar", quantity: "400g" },
      { name: "Citron", quantity: "1" },
      { name: "Sauce tartare", quantity: "1 pot" },
    ],
  },
  {
    keywords: ["saucisse fumee"],
    ingredients: [
      { name: "Saucisses fumées", quantity: "4" },
      { name: "Moutarde", quantity: "2 c. à soupe" },
    ],
  },
  {
    keywords: ["petits pois"],
    ingredients: [
      { name: "Petits pois", quantity: "400g" },
      { name: "Oignon", quantity: "1" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
  {
    keywords: ["cake sale", "cake"],
    ingredients: [
      { name: "Farine", quantity: "200g" },
      { name: "Oeufs", quantity: "3" },
      { name: "Lait", quantity: "10cl" },
      { name: "Lardons", quantity: "150g" },
      { name: "Olives vertes", quantity: "100g" },
      { name: "Emmental râpé", quantity: "100g" },
    ],
  },
  {
    keywords: ["crepe", "crepes"],
    ingredients: [
      { name: "Farine", quantity: "250g" },
      { name: "Oeufs", quantity: "4" },
      { name: "Lait", quantity: "50cl" },
      { name: "Beurre", quantity: "40g" },
    ],
  },
  {
    keywords: ["gratin de courgettes", "gratin courgettes", "gratin courgette"],
    ingredients: [
      { name: "Courgettes", quantity: "4" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Emmental râpé", quantity: "120g" },
      { name: "Ail", quantity: "1 gousse" },
      { name: "Oeufs", quantity: "2" },
    ],
  },
  {
    keywords: ["oeufs au plat", "oeuf au plat"],
    ingredients: [
      { name: "Oeufs", quantity: "4" },
      { name: "Beurre", quantity: "20g" },
      { name: "Pain", quantity: "4 tranches" },
    ],
  },
  {
    keywords: ["oeufs brouilles", "oeuf brouille"],
    ingredients: [
      { name: "Oeufs", quantity: "6" },
      { name: "Beurre", quantity: "30g" },
      { name: "Crème fraîche", quantity: "5cl" },
      { name: "Ciboulette", quantity: "1 bouquet" },
    ],
  },
  {
    keywords: ["oeufs coque", "oeuf coque", "oeufs a la coque", "oeuf a la coque"],
    ingredients: [
      { name: "Oeufs", quantity: "4" },
      { name: "Pain", quantity: "4 tranches" },
      { name: "Beurre", quantity: "25g" },
    ],
  },
  {
    keywords: ["boeuf carotte", "boeuf carottes", "boeuf aux carottes"],
    ingredients: [
      { name: "Boeuf à braiser", quantity: "800g" },
      { name: "Carottes", quantity: "5" },
      { name: "Oignon", quantity: "2" },
      { name: "Ail", quantity: "2 gousses" },
      { name: "Bouillon de boeuf", quantity: "1 cube" },
    ],
  },
  {
    keywords: ["boeuf saute", "saute de boeuf", "pave de boeuf", "filet de boeuf", "entrecote", "bavette"],
    ingredients: [
      { name: "Boeuf", quantity: "600g" },
      { name: "Beurre", quantity: "25g" },
      { name: "Oignon", quantity: "1" },
      { name: "Ail", quantity: "1 gousse" },
    ],
  },
  {
    keywords: ["galette", "galettes"],
    ingredients: [
      { name: "Galettes de sarrasin", quantity: "4" },
      { name: "Jambon", quantity: "4 tranches" },
      { name: "Oeufs", quantity: "4" },
      { name: "Emmental râpé", quantity: "100g" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
  {
    keywords: ["wrap", "wraps"],
    ingredients: [
      { name: "Tortillas", quantity: "4" },
      { name: "Poulet", quantity: "300g" },
      { name: "Salade verte", quantity: "1" },
      { name: "Tomates", quantity: "2" },
      { name: "Fromage frais", quantity: "100g" },
    ],
  },
  {
    keywords: ["puree"],
    ingredients: [
      { name: "Pommes de terre", quantity: "800g" },
      { name: "Lait", quantity: "20cl" },
      { name: "Beurre", quantity: "40g" },
    ],
  },
  {
    keywords: ["frites", "frite"],
    ingredients: [
      { name: "Pommes de terre", quantity: "800g" },
      { name: "Huile", quantity: "3 c. à soupe" },
    ],
  },
  {
    keywords: ["lentilles", "lentille"],
    ingredients: [
      { name: "Lentilles vertes", quantity: "300g" },
      { name: "Carottes", quantity: "2" },
      { name: "Oignon", quantity: "1" },
      { name: "Bouillon de légumes", quantity: "1 cube" },
    ],
  },
  {
    keywords: ["courgettes", "courgette"],
    ingredients: [
      { name: "Courgettes", quantity: "3" },
      { name: "Huile d'olive", quantity: "2 c. à soupe" },
      { name: "Ail", quantity: "1 gousse" },
    ],
  },
  {
    keywords: ["pommes de terre", "pomme de terre", "patates", "patate"],
    ingredients: [
      { name: "Pommes de terre", quantity: "800g" },
      { name: "Beurre", quantity: "25g" },
      { name: "Ail", quantity: "1 gousse" },
    ],
  },
  {
    keywords: ["saumon"],
    ingredients: [
      { name: "Pavés de saumon", quantity: "4" },
      { name: "Citron", quantity: "1" },
      { name: "Crème fraîche", quantity: "15cl" },
      { name: "Huile d'olive", quantity: "2 c. à soupe" },
    ],
  },
  {
    keywords: ["cabillaud", "colin"],
    ingredients: [
      { name: "Filets de cabillaud", quantity: "4" },
      { name: "Citron", quantity: "1" },
      { name: "Beurre", quantity: "25g" },
      { name: "Crème fraîche", quantity: "15cl" },
    ],
  },
  {
    keywords: ["steak"],
    ingredients: [
      { name: "Steak", quantity: "4" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
  {
    keywords: ["poisson"],
    ingredients: [
      { name: "Filets de poisson", quantity: "4" },
      { name: "Citron", quantity: "1" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
  {
    keywords: ["veloute", "soupe", "potage"],
    ingredients: [
      { name: "Carottes", quantity: "3" },
      { name: "Poireaux", quantity: "2" },
      { name: "Pommes de terre", quantity: "2" },
      { name: "Oignon", quantity: "1" },
      { name: "Bouillon de légumes", quantity: "1 cube" },
    ],
  },
  {
    keywords: ["quiche"],
    ingredients: [
      { name: "Pâte brisée", quantity: "1" },
      { name: "Oeufs", quantity: "3" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Emmental râpé", quantity: "100g" },
    ],
  },
  {
    keywords: ["tarte"],
    ingredients: [
      { name: "Pâte brisée", quantity: "1" },
      { name: "Oeufs", quantity: "3" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Emmental râpé", quantity: "80g" },
    ],
  },
  {
    keywords: ["salade"],
    ingredients: [
      { name: "Salade verte", quantity: "1" },
      { name: "Tomates", quantity: "2" },
      { name: "Concombre", quantity: "1" },
      { name: "Vinaigrette", quantity: "3 c. à soupe" },
    ],
  },
  {
    keywords: ["gratin"],
    ingredients: [
      { name: "Pommes de terre", quantity: "600g" },
      { name: "Crème fraîche", quantity: "20cl" },
      { name: "Lait", quantity: "15cl" },
      { name: "Emmental râpé", quantity: "120g" },
    ],
  },
  {
    keywords: ["curry"],
    ingredients: [
      { name: "Lait de coco", quantity: "20cl" },
      { name: "Curry", quantity: "2 c. à café" },
      { name: "Oignon", quantity: "1" },
      { name: "Riz", quantity: "300g" },
    ],
  },
  {
    keywords: ["poulet"],
    ingredients: [
      { name: "Filets de poulet", quantity: "500g" },
      { name: "Oignon", quantity: "1" },
      { name: "Huile d'olive", quantity: "2 c. à soupe" },
      { name: "Ail", quantity: "1 gousse" },
    ],
  },
  {
    keywords: ["dinde"],
    ingredients: [
      { name: "Escalopes de dinde", quantity: "500g" },
      { name: "Crème fraîche", quantity: "15cl" },
      { name: "Champignons", quantity: "200g" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
  {
    keywords: ["porc", "filet mignon"],
    ingredients: [
      { name: "Côtes de porc", quantity: "4" },
      { name: "Oignon", quantity: "1" },
      { name: "Beurre", quantity: "20g" },
      { name: "Ail", quantity: "1 gousse" },
    ],
  },
  {
    keywords: ["jambon"],
    ingredients: [
      { name: "Jambon", quantity: "4 tranches" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
  {
    keywords: ["pates", "spaghetti", "tagliatelle", "coquillette", "penne"],
    ingredients: [
      { name: "Pâtes", quantity: "400g" },
      { name: "Beurre", quantity: "25g" },
      { name: "Parmesan", quantity: "50g" },
    ],
  },
  {
    keywords: ["riz"],
    ingredients: [
      { name: "Riz", quantity: "300g" },
      { name: "Beurre", quantity: "20g" },
    ],
  },
]


/**
 * Génère une recette par défaut équilibrée pour un nom de plat donné.
 */
export function getDefaultRecipeForDish(dishName: string): ExtractedIngredient[] {
  const norm = normalizeName(dishName)
  if (!norm || /^restes?\b/i.test(norm)) return []

  const unaccented = norm
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  // 1. Recherche dans les recettes classiques précises
  for (const classic of CLASSIC_DISH_RECIPES) {
    if (
      classic.keywords.some((kw) => {
        const cleanKw = kw.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        if (cleanKw.length <= 3) {
          const boundaryPattern = new RegExp(`(?:^|\\s)${cleanKw}(?:\\s|$)`)
          return boundaryPattern.test(unaccented)
        }
        return norm.includes(kw) || unaccented.includes(cleanKw)
      })
    ) {
      return classic.ingredients.map((ing) => toExtractedIngredient(ing.name, ing.quantity))
    }
  }

  // 2. Recherche par correspondance dans STAPLE_MEALS (auto-planner)
  for (const staple of STAPLE_MEALS) {
    const stapleClean = staple.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    if (
      unaccented === stapleClean ||
      (unaccented.length >= 6 && (stapleClean.includes(unaccented) || unaccented.includes(stapleClean)))
    ) {
      return staple.ingredients.map((ing) => toExtractedIngredient(ing))
    }
  }

  // Si aucune recette précise et exacte n'est connue : ne rien inventer (liste vide)
  return []
}

/**
 * Nettoie le nom d'un plat extrait d'un planning ou d'une liste.
 */
export function cleanDishName(rawName: string): string {
  if (!rawName) return ""
  let s = rawName.trim()
  if (isAiErrorOrRefusalLine(s)) return ""

  // Retirer markdown gras / italique / titres
  s = s.replace(/[*#_]/g, "").trim()
  s = s.replace(/^["'«»“”]+|["'«»“”]+$/g, "").trim()
  if (isAiErrorOrRefusalLine(s)) return ""

  // Si la ligne contient un créneau précédé de bruit ou en milieu de ligne, cibler le contenu après le créneau
  const slotMatch = s.match(
    /\b(?:midi|soir|d[eé]jeuner|d[iî]ner|cr[eé]neau\s*\d+)\s*[:=\-–—.]\s*(.+)$/i
  )
  if (slotMatch) {
    s = slotMatch[1]
  }

  // Si la chaîne est juste un nom de jour ou créneau sans plat, ce n'est pas un plat
  if (
    /^(?:[-*•+–—\s\d.)\]>]*)(?:(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s+(?:midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+))?|(?:midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+))\s*[:\-–—.]?\s*$/i.test(
      s
    )
  ) {
    return ""
  }

  // Nettoyer préfixes de jour ou créneau résiduels
  s = s.replace(
    /^(?:[-*•+–—\s\d.)\]>]*)(?:(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s+(?:midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+))?|(?:midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+))\s*[:\-–—.]\s*/i,
    ""
  )
  s = s.replace(/^(?:midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+)\s*[:\-–—.]\s*/i, "")
  // Nettoyer annotations entre parenthèses ou astérisques courantes en premier
  s = s.replace(
    /\s*\(\s*(?:non renseign[eé]|repas au restaurant|repas ext[eé]rieur|optionnel|midi|soir|d[eé]jeuner|d[iî]ner|rapide|lecture|note).*?\)/gi,
    ""
  )
  s = s.replace(/\s*\(\s*[«"']?\s*(?:roste|reste)\s*[»"']?\s*\)/gi, "")
  s = s.replace(/\s*\*(?:non renseign[eé]|repas au restaurant|non préparé|lecture|note).*?\*\s*/gi, "")
  s = s.replace(/^[©®™ÿ\d\s()<>+=–—\-.*•]+/, "")
  s = s.replace(/\s*&[a-zà-ÿ0-9]*$/i, "")
  s = s.replace(/[^a-zà-ÿ0-9)]+$/i, "")
  s = s.replace(/[*#_]/g, "").trim()
  s = s.replace(/[.:;!,\s]+$/, "").trim()
  // Normalisation des restes et coquilles manuscrites
  if (/^rete$/i.test(s) || /^roste$/i.test(s)) {
    s = "Reste"
  }

  // Élimination des mentions non-plats
  if (isAiErrorOrRefusalLine(s)) {
    return ""
  }
  if (/^(?:non renseign[eé]|libre|rien|aucun|invit[eé](?:\([a-z]\))?e?s?)$/i.test(s)) {
    return ""
  }
  if (
    /^(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|midi|soir|d[eé]jeuner|d[iî]ner)$/i.test(
      s
    )
  ) {
    return ""
  }

  return displayName(s)
}

const COMPOUND_DISH_SPLIT_REGEX = /(?:\s*(?:\/|\||\+|;)\s*|\s+[-–—&]\s+)/

/**
 * Découpe une ligne de plat composée (ex: "Haricots verts / Poisson", "Pizza - resto")
 * en plats individuels sans casser les noms composés à trait d'union (Croque-monsieur, Chou-fleur, etc.).
 */
export function splitCompoundDishLine(rawDish: string): string[] {
  const cleaned = cleanDishName(rawDish)
  if (!cleaned || /^restes?\b/i.test(cleaned)) return []

  const rawParts = cleaned.split(COMPOUND_DISH_SPLIT_REGEX)
  const parts: string[] = []
  for (const rawPart of rawParts) {
    const segment = cleanDishName(rawPart)
    if (!segment || segment.length < 2) continue
    if (/^restes?\b/i.test(segment) || /^resto$/i.test(segment)) continue
    parts.push(segment)
  }

  return parts
}

export const HEADER_LINE_REGEX =
  /^(?:planning|menu|programme|repas|id[eé]es?\s+de\s+repas|semaine|liste\s+de\s+plats?)(?:\s+(?:de\s+la\s+semaine|semaine|\d+))?\s*:?\s*$/i

export const DAY_PREFIX_LINE_REGEX =
  /^(?:[-*•+–—\s\d.)\]>]*\*{0,2})(?:(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s*\(\d+\))?(?:\s*\*{0,2}\s+(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+))?|(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter|cr[eé]neau\s*\d+))\s*\*{0,2}\s*[:\-–—.]\s*(.+)$/i

export const DAY_STANDALONE_REGEX =
  /^(?:[-*•+–—\s\d.)\]>]*\*{0,2})(?:(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s*\*{0,2}\s+(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter))?|(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter))\s*\*{0,2}\s*[:\-–—.]?\s*$/i

const DAY_NAMES_LIST = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]

const PREAMBLE_LINE_REGEX = /^(?:let'?s\s+look\b|here\s+is\b|here'?s\b|voici\b)/i

export function normalizeDayLines(lines: string[]): string[] {
  return normalizePlanningDayLines(lines, false)
}

function normalizePlanningDayLines(lines: string[], preserveDayMarkers: boolean): string[] {
  const result: string[] = []
  let currentDay = ""
  let currentSlot = ""
  let mealsUnderCurrentDay = 0

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const line = raw.trim()
    if (!line) continue

    const strippedLeading = line.replace(/^[\s#*•+–—\d.)\]>]+/, "").trim()
    const cleanNoMd = strippedLeading.replace(/\*\*/g, "").replace(/__/g, "").trim()
    if (!cleanNoMd) continue

    if (PREAMBLE_LINE_REGEX.test(cleanNoMd)) continue

    if (
      HEADER_LINE_REGEX.test(cleanNoMd) ||
      /^(?:Cas\s+[A-C]\b|Recette\b|Ingr[eé]dients?\b|Notes?\b|Annotations?\b|R[eé]capitulatif\b|PLAT\s*:|={2,}|-{3,})/i.test(cleanNoMd)
    ) {
      currentDay = ""
      currentSlot = ""
      mealsUnderCurrentDay = 0
      result.push(line)
      continue
    }

    // Cas 0 : Ligne avec notations midi/soir entre parenthèses : "Samedi : Plat 1 (midi), Plat 2 (soir)"
    const parenParen = cleanNoMd.match(
      /^([a-zà-ÿ]+)(?:\s*\(\d+\))?\s*[:\-–—.]\s*(.+?)\s*\(midi\)\s*(?:[|/;,]|\bet\b)?\s*(.+?)\s*\(soir\)\s*[.!]?\s*$/i
    )
    if (parenParen) {
      const day = parenParen[1].toLowerCase()
      if (DAY_NAMES_LIST.includes(day)) {
        result.push(`${day} midi : ${parenParen[2].trim()}`)
        result.push(`${day} soir : ${parenParen[3].trim()}`)
        currentDay = day
        currentSlot = ""
        mealsUnderCurrentDay = 2
        continue
      }
    }

    // Cas 1 : Ligne composée "Lundi midi : ... | soir : ..." ou "/ soir : ..."
    const compound = cleanNoMd.match(
      /^([a-zà-ÿ]+)\s+(?:midi|d[eé]jeuner)\s*[:\-–—.]\s*(.+?)\s*(?:[|/;,]|\bet\b)\s*(?:soir|d[iî]ner)\s*[:\-–—.]\s*(.+)$/i
    )
    if (compound) {
      const day = compound[1].toLowerCase()
      if (DAY_NAMES_LIST.includes(day)) {
        result.push(`${day} midi : ${compound[2].trim()}`)
        result.push(`${day} soir : ${compound[3].trim()}`)
        currentDay = day
        currentSlot = ""
        mealsUnderCurrentDay = 2
        continue
      }
    }

    // Cas 2 : Ligne commençant par un jour ET un créneau avec plat (ex: "Lundi midi : Salade")
    const daySlotMatch = cleanNoMd.match(
      /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s*\(\d+\))?\s+(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter)\s*[:\-–—.]\s*(.+)$/i
    )
    if (daySlotMatch) {
      const day = daySlotMatch[1].toLowerCase()
      const slot = daySlotMatch[2].toLowerCase()
      const dish = daySlotMatch[3].trim()
      result.push(`${day} ${slot} : ${dish}`)
      currentDay = day
      currentSlot = ""
      mealsUnderCurrentDay = slot === "midi" || slot.includes("dej") || slot.includes("déej") ? 1 : 2
      continue
    }

    // Cas 2b : Jour ET créneau SEULS sur la ligne (ex: "LUNDI MIDI")
    const daySlotOnlyMatch = cleanNoMd.match(
      /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s*\(\d+\))?\s+(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter)\s*[:\-–—.]?\s*$/i
    )
    if (daySlotOnlyMatch) {
      currentDay = daySlotOnlyMatch[1].toLowerCase()
      currentSlot = daySlotOnlyMatch[2].toLowerCase()
      mealsUnderCurrentDay = currentSlot === "midi" || currentSlot.includes("dej") ? 0 : 1
      if (preserveDayMarkers) result.push(`${currentDay} ${currentSlot}`)
      continue
    }

    // Cas 3 : Ligne étant uniquement un nom de jour (ex: "SAMEDI", "### **Lundi**", "Lundi :")
    const dayOnlyMatch = cleanNoMd.match(
      /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s*\(\d+\))?\s*[:\-–—.]?\s*$/i
    )
    if (dayOnlyMatch) {
      currentDay = dayOnlyMatch[1].toLowerCase()
      currentSlot = ""
      mealsUnderCurrentDay = 0
      if (preserveDayMarkers) result.push(currentDay)
      continue
    }

    // Cas 4 : Ligne commençant par un jour suivi d'un plat (ex: "Samedi - Haricot vert / Poisson" ou "Lundi : Pâtes")
    const dayDishMatch = cleanNoMd.match(
      /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?:\s*\(\d+\))?\s*[:\-–—.]\s*(.+)$/i
    )
    if (dayDishMatch) {
      currentDay = dayDishMatch[1].toLowerCase()
      currentSlot = ""
      const rest = dayDishMatch[2].trim()
      const slotInRest = rest.match(/^(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter)\s*[:\-–—.]\s*(.+)$/i)
      if (slotInRest) {
        result.push(`${currentDay} ${slotInRest[1].toLowerCase()} : ${slotInRest[2].trim()}`)
        mealsUnderCurrentDay = 1
      } else {
        result.push(`${currentDay} midi : ${rest}`)
        mealsUnderCurrentDay = 1
      }
      continue
    }

    // Cas 5 : Créneau seul sous un jour (ex: "Midi : Salade" ou "**Soir :** Panini")
    const slotOnlyMatch = cleanNoMd.match(
      /^(midi|soir|d[eé]jeuner|d[iî]ner|matin|go[uû]ter)\s*[:\-–—.]\s*(.+)$/i
    )
    if (slotOnlyMatch && currentDay) {
      const slot = slotOnlyMatch[1].toLowerCase()
      const dish = slotOnlyMatch[2].trim()
      result.push(`${currentDay} ${slot} : ${dish}`)
      currentSlot = ""
      mealsUnderCurrentDay = slot === "midi" || slot.includes("dej") || slot.includes("déej") ? 1 : 2
      continue
    }

    // Cas 6 : Ligne plat sans créneau explicite sous un jour actif
    if (currentDay && mealsUnderCurrentDay < 2) {
      if (
        cleanNoMd.length >= 2 &&
        !/^(?:ingr|plat\b|repas|semaine|accompagnement|compl[eé]ment)/i.test(cleanNoMd)
      ) {
        const slot = currentSlot || (mealsUnderCurrentDay === 0 ? "midi" : "soir")
        result.push(`${currentDay} ${slot} : ${cleanNoMd}`)
        currentSlot = ""
        mealsUnderCurrentDay++
        continue
      }
    }

    result.push(line)
  }
  return result
}
const PLAT_MARKER_REGEX =
  /^(?:={2,}\s*)?PLAT\s*:\s*([^\n=]+?)(?:\s*={2,})?$/i

function parseSingleRecipe(
  rawText: string,
  source?: "url" | "text" | "json-ld" | "image"
): ExtractedRecipe {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  if (lines.length === 0) {
    return { title: "", ingredients: [], detailedIngredients: [], source: source ?? "text" }
  }

  // 1. Recherche du titre
  let title = ""
  let titleLineIndex = -1

  // Filtres de lignes à ignorer pour le titre
  const nonTitleRegex =
    /^(ingr[eé]dients?|pr[eé]paration|[eé]tapes?|instructions?|pour\s+\d+|temps\s+de|cuisson|repos|recette\s*:?$)/i

  for (let i = 0; i < Math.min(lines.length, 5); i++) {
    const line = lines[i].replace(/^[#*_\s]+|[#*_\s]+$/g, "").trim()
    if (!line || nonTitleRegex.test(line) || /^[-*•+–—]/.test(lines[i])) continue

    // Si la ligne commence par "Recette de..." ou "Recette : ...", nettoyer
    const cleanTitle = line
      .replace(/^recette\s*(de\s+la\s+|de\s+l['’]\s*|du\s+|des\s+|de\s+|d['’]\s*|:\s*)/i, "")
      .replace(/[.:;!]+$/, "")
      .trim()
    if (cleanTitle.length >= 3 && cleanTitle.length <= 80) {
      title = cleanTitle
      titleLineIndex = i
      break
    }
  }

  // 2. Recherche et découpage de la section Ingrédients
  const ingredientLines: string[] = []
  let inIngredientsSection = false
  let sectionExplicitlyFound = false

  const ingredientHeaderRegex = /^ingr[eé]dients?\b/i
  const stopSectionRegex =
    /^(pr[eé]paration|[eé]tapes?|instructions?|cuisson|progression|marche\s+à\s+suivre)\b/i

  for (let i = 0; i < lines.length; i++) {
    if (i === titleLineIndex) continue
    const line = lines[i]

    if (ingredientHeaderRegex.test(line)) {
      inIngredientsSection = true
      sectionExplicitlyFound = true
      continue
    }

    if (inIngredientsSection && stopSectionRegex.test(line)) {
      break
    }

    if (inIngredientsSection) {
      ingredientLines.push(line)
    }
  }

  // Si aucune section "Ingrédients" n'est explicitement balisée :
  // On prend toutes les lignes hors titre qui ressemblent à des ingrédients
  if (!sectionExplicitlyFound) {
    for (let i = 0; i < lines.length; i++) {
      if (i === titleLineIndex) continue
      const line = lines[i]
      if (stopSectionRegex.test(line)) break
      // Si la ligne ressemble à une puce ou à une ligne courte
      if (
        /^[-*•+–—]/.test(line) ||
        (line.length <= 90 && !line.includes(". "))
      ) {
        ingredientLines.push(line)
      }
    }
  }

  // Si on a très peu de lignes mais que certaines ont des virgules (ex: "Spaghetti, lardons, oeufs")
  const rawIngredients: string[] = []
  for (const line of ingredientLines) {
    if (line.includes(",") && !/^[-*•+–—]/.test(line) && line.length < 150) {
      const parts = line.split(",").map((p) => p.trim()).filter(Boolean)
      rawIngredients.push(...parts)
    } else {
      rawIngredients.push(line)
    }
  }

  // 3. Normalisation et déduplication des ingrédients
  const cleaned: string[] = []
  const detailedIngredients: ExtractedIngredient[] = []
  const seenNorms = new Set<string>()

  for (const raw of rawIngredients) {
    const parsedList = parseIngredientLine(raw)
    if (parsedList.length === 0) continue

    for (const parsed of parsedList) {
      const norm = normalizeName(parsed.name)
      // Éviter les lignes parasites qui sont des phrases d'instructions
      if (norm.length > 60 || norm.includes("melanger") || norm.includes("verser")) {
        continue
      }

      if (!seenNorms.has(norm)) {
        seenNorms.add(norm)
        cleaned.push(parsed.name)
        detailedIngredients.push(parsed)
      }
    }
  }

  return {
    title: title ? displayName(title) : "Nouvelle recette",
    ingredients: cleaned,
    detailedIngredients,
    source: source ?? "text",
  }
}
const FRENCH_CULINARY_HINTS: Record<string, true> = {
  lundi: true, mardi: true, mercredi: true, jeudi: true, vendredi: true, samedi: true, dimanche: true,
  midi: true, soir: true, dejeuner: true, diner: true, matin: true, gouter: true, repas: true, menu: true, semaine: true, planning: true,
  viande: true, boeuf: true, poulet: true, porc: true, dinde: true, veau: true, jambon: true, steak: true, poisson: true, saumon: true, cabillaud: true, colin: true, thon: true, crevette: true, crevettes: true,
  pate: true, pates: true, spaghetti: true, tagliatelle: true, tagliatelles: true, riz: true, semoule: true, quinoa: true, lentille: true, lentilles: true,
  pomme: true, pommes: true, patate: true, patates: true, frite: true, frites: true, salade: true, soupe: true, veloute: true, potage: true,
  haricot: true, haricots: true, courgette: true, courgettes: true, carotte: true, carottes: true, poireau: true, poireaux: true, brocoli: true, chou: true, epinard: true, epinards: true, champignon: true, champignons: true, tomate: true, tomates: true,
  fromage: true, oeuf: true, oeufs: true, omelette: true, pain: true, crepe: true, crepes: true, galette: true, galettes: true, wrap: true, wraps: true, tarte: true,
  pizza: true, burger: true, tacos: true, fajitas: true, couscous: true, risotto: true, blanquette: true, raclette: true, ratatouille: true, taboule: true, chili: true, dahl: true, tajine: true, ramen: true, sushi: true,
  cake: true, gnocchi: true, gnocci: true, sauce: true, creme: true, huile: true, beurre: true, sel: true, poivre: true,
  plat: true, recette: true, reste: true, restes: true, curry: true, gratin: true, quiche: true, lasagne: true, lasagnes: true, puree: true,
  panini: true, nems: true, tartiflette: true, bolo: true, bolognaise: true, carbonara: true, croque: true, croissant: true, chevre: true, endive: true, endives: true, calmar: true, saucisse: true, saucisses: true, roti: true, hachis: true, parmentier: true, bourguignon: true, rougail: true,
}

export function isOcrGibberish(text: string): boolean {
  if (!text || text.trim().length < 5) return true
  const norm = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
  const words = norm.split(/[^a-z0-9]+/)
  const foundHint = words.some((w) => Boolean(FRENCH_CULINARY_HINTS[w]))
  return !foundHint
}

/**
 * Détecte si le texte représente une recette unique ou une liste/planning de plats,
 * et extrait chaque plat avec ses ingrédients réels ou par défaut.
 */
export function extractMealsFromText(
  rawText: string,
  source?: "url" | "text" | "json-ld" | "image",
  forceKind?: "list" | "single",
  options?: { splitCompoundDishes?: boolean; skipOcrGibberishCheck?: boolean }
): ExtractedMealBatch {
  const splitCompoundDishes = options?.splitCompoundDishes === true
  const trimmed = rawText.trim()
  if (!trimmed) {
    return {
      kind: "single",
      meals: [{ title: "", ingredients: [], detailedIngredients: [], source: source ?? "text" }],
      source: source ?? "text",
    }
  }

  if (source === "image" && isAiErrorOrRefusalText(rawText)) {
    throw new Error(
      "L'image n'a pas pu être lue par l'IA. Vérifiez la netteté et l'éclairage de la photo, ou utilisez l'onglet Texte."
    )
  }

  if (source === "image" && !options?.skipOcrGibberishCheck && isOcrGibberish(rawText)) {
    throw new Error(
      "L'écriture manuscrite sur cette photo n'a pas pu être reconnue par l'OCR local. Pour importer vos repas, utilisez l'onglet Texte (saisie ou dictée vocale au micro) ou activez une clé Google Gemini 100% gratuite (sans carte bancaire sur aistudio.google.com)."
    )
  }

  const createCollector = () => {
    const meals: ExtractedRecipe[] = []
    const mealByNorm = new Map<string, ExtractedRecipe>()
    let groupCounter = 0

    const addExplicitMeal = (
      title: string,
      ingredients: string[],
      detailedIngredients: ExtractedIngredient[]
    ) => {
      const norm = normalizeName(title)
      if (!norm) return
      const existing = mealByNorm.get(norm)
      if (existing) {
        if (splitCompoundDishes) {
          existing.occurrences = (existing.occurrences ?? 1) + 1
        }
        return
      }
      const recipe: ExtractedRecipe = {
        title,
        ingredients,
        detailedIngredients,
        isDefaultRecipe: false,
        recipeSource: "extracted",
        source: source ?? "text",
        ...(splitCompoundDishes ? { occurrences: 1 } : {}),
      }
      mealByNorm.set(norm, recipe)
      meals.push(recipe)
    }

    const addDishLine = (rawDish: string) => {
      const cleanedFull = cleanDishName(rawDish)
      if (!cleanedFull || cleanedFull.length < 2 || /^restes?\b/i.test(cleanedFull)) return

      const parts = splitCompoundDishes ? splitCompoundDishLine(rawDish) : [cleanedFull]
      if (parts.length === 0) return

      const isGroup = splitCompoundDishes && parts.length >= 2
      const groupId = isGroup ? `grp-${++groupCounter}` : undefined
      const groupLabel = isGroup ? cleanedFull : undefined

      for (const part of parts) {
        if (part.length < 2 || /^restes?\b/i.test(part)) continue
        const norm = normalizeName(part)
        if (!norm) continue

        const existing = mealByNorm.get(norm)
        if (existing) {
          if (splitCompoundDishes) {
            existing.occurrences = (existing.occurrences ?? 1) + 1
          }
          continue
        }

        const defaultIngs = getDefaultRecipeForDish(part)
        const recipe: ExtractedRecipe = {
          title: part,
          ingredients: defaultIngs.map((i) => i.name),
          detailedIngredients: defaultIngs,
          isDefaultRecipe: true,
          recipeSource: defaultIngs.length > 0 ? "default" : "none",
          source: source ?? "text",
          ...(splitCompoundDishes ? { occurrences: 1 } : {}),
          ...(groupId ? { sourceGroupId: groupId, sourceGroupLabel: groupLabel } : {}),
        }
        mealByNorm.set(norm, recipe)
        meals.push(recipe)
      }
    }

    return { meals, addExplicitMeal, addDishLine }
  }

  const lines = normalizeDayLines(
    rawText.split(/\r?\n/).filter((line) => !isAiErrorOrRefusalLine(line))
  ).filter((line) => !isAiErrorOrRefusalLine(line))

  if (lines.length === 0) {
    return {
      kind: "single",
      meals: [],
      source: source ?? "text",
    }
  }
  // Heuristique 1 : Marqueurs multi-plats explicites (=== PLAT : [Nom] === ou PLAT : [Nom])
  const platMarkerCount = lines.filter((l) => PLAT_MARKER_REGEX.test(l.trim())).length
  if (platMarkerCount > 0) {
    const mealBlocks: { title: string; lines: string[] }[] = []
    let currentBlock: { title: string; lines: string[] } | null = null

    for (const line of lines) {
      const m = line.trim().match(PLAT_MARKER_REGEX)
      if (m) {
        if (currentBlock) mealBlocks.push(currentBlock)
        currentBlock = { title: cleanDishName(m[1]), lines: [] }
      } else if (currentBlock) {
        const cleanL = line.replace(/[*#_]/g, "").trim()
        if (
          /^(?:-{3,}|={3,}|_{3,}|\*{3,})/i.test(line.trim()) ||
          /^(?:r[eé]capitulatif|planning|menu|programme|bon\s+app[eé]tit)/i.test(cleanL) ||
          DAY_PREFIX_LINE_REGEX.test(line.trim())
        ) {
          mealBlocks.push(currentBlock)
          currentBlock = null
          continue
        }
        currentBlock.lines.push(line)
      }
    }
    if (currentBlock) mealBlocks.push(currentBlock)

    if (mealBlocks.length > 0) {
      const collector = createCollector()

      for (const block of mealBlocks) {
        const blockText = block.lines.join("\n").trim()
        const parsed = blockText ? parseSingleRecipe(blockText, source) : null
        if (parsed && parsed.detailedIngredients.length > 0) {
          collector.addExplicitMeal(block.title, parsed.ingredients, parsed.detailedIngredients)
        } else {
          collector.addDishLine(block.title)
        }
      }

      // Compléter avec les éventuels plats distincts mentionnés dans les lignes de planning
      for (const line of lines) {
        const m = line.trim().match(DAY_PREFIX_LINE_REGEX)
        if (m) {
          const dishRaw = m[4] || m[2]
          collector.addDishLine(dishRaw)
        }
      }

      if (collector.meals.length > 0) {
        return {
          kind: collector.meals.length > 1 ? "list" : "single",
          meals: collector.meals,
          source: source ?? "text",
        }
      }
    }
  }

  // Heuristique 2 : Lignes commençant par des jours de la semaine ou créneaux
  const dayLinesCount = lines.filter((l) => DAY_PREFIX_LINE_REGEX.test(l.trim())).length
  if (dayLinesCount >= 2) {
    const collector = createCollector()

    for (const line of lines) {
      const trimmedLine = line.trim()
      if (!trimmedLine || HEADER_LINE_REGEX.test(trimmedLine)) continue

      const match = trimmedLine.match(DAY_PREFIX_LINE_REGEX)
      if (match) {
        const dishRaw = match[4] || match[2]
        collector.addDishLine(dishRaw)
      }
    }

    return {
      kind: collector.meals.length > 1 ? "list" : "single",
      meals: collector.meals,
      source: source ?? "text",
    }
  }

  // Heuristique 2.5 : Ligne unique avec plusieurs plats séparés par des virgules
  if (lines.length === 1 && lines[0].includes(",")) {
    const commaParts = lines[0].split(/[,;]+/).map((p) => p.trim()).filter((p) => p.length >= 2)
    const hasAnyQty = commaParts.some((p) => extractIngredientQuantity(p) !== undefined)
    if (!hasAnyQty && commaParts.length >= 2) {
      const collector = createCollector()
      for (const part of commaParts) {
        collector.addDishLine(part)
      }
      if (collector.meals.length >= 2) {
        return { kind: "list", meals: collector.meals, source: source ?? "text" }
      }
    }
  }

  // Heuristique 3 : Liste à puces, numérotée ou simple liste de plats sans en-tête d'ingrédients
  const hasIngredientHeader = lines.some((l) => /^ingr[eé]dients?\b/i.test(l.trim()))
  if (!hasIngredientHeader) {
    const nonInstructionLines = lines.filter((l) => {
      const t = l.trim()
      if (!t || HEADER_LINE_REGEX.test(t)) return false
      if (/^(pr[eé]paration|[eé]tapes?|instructions?|cuisson)\b/i.test(t)) return false
      return t.length >= 3 && t.length <= 80 && !t.includes(". ")
    })
    // Vérifier si une des lignes ressemble à une liste d'ingrédients séparés par des virgules
    const hasCommaIngredientsLine = nonInstructionLines.some((l) => {
      if (!l.includes(",")) return false
      const parts = l.split(",")
      return (
        parts.length >= 3 ||
        parts.some((p) => extractIngredientQuantity(p.trim()) !== undefined)
      )
    })

    const allHaveBullets =
      nonInstructionLines.length >= 2 &&
      nonInstructionLines.every((l) => /^[-*•+–—\d.)\]]/.test(l.trim()))

    let qtyCount = 0
    for (const line of nonInstructionLines) {
      if (extractIngredientQuantity(line) !== undefined) {
        qtyCount++
      }
    }
    const hasFewOrNoQuantities =
      nonInstructionLines.length > 0 &&
      (qtyCount === 0 || qtyCount / nonInstructionLines.length < 0.25)

    if (
      !hasCommaIngredientsLine &&
      hasFewOrNoQuantities &&
      (allHaveBullets || nonInstructionLines.length >= 2)
    ) {
      const collector = createCollector()

      for (const line of nonInstructionLines) {
        collector.addDishLine(line)
      }

      if (collector.meals.length > 0) {
        return {
          kind: collector.meals.length > 1 ? "list" : "single",
          meals: collector.meals,
          source: source ?? "text",
        }
      }
    }
  }

  // Si le mode planning / liste de plats est explicitement requis
  if (forceKind === "list") {
    const listLines = lines.filter((l) => {
      const t = l.trim()
      if (!t || HEADER_LINE_REGEX.test(t)) return false
      return t.length >= 2 && !/^(?:ingr[eé]dients?|pr[eé]paration|[eé]tapes?|cuisson)\b/i.test(t)
    })
    const collector = createCollector()
    for (const l of listLines) {
      collector.addDishLine(l)
    }
    if (collector.meals.length > 0) {
      return { kind: "list", meals: collector.meals, source: source ?? "text" }
    }
    if (listLines.length > 0) {
      return { kind: "list", meals: [], source: source ?? "text" }
    }
  }

  // Plat unique
  const single = parseSingleRecipe(
    lines.filter((line) => !HEADER_LINE_REGEX.test(line.trim())).join("\n"),
    source
  )
  if (
    isAiErrorOrRefusalLine(single.title) ||
    (single.title === "Nouvelle recette" && single.detailedIngredients.length === 0)
  ) {
    return {
      kind: "single",
      meals: [],
      source: source ?? "text",
    }
  }
  if (single.detailedIngredients.length === 0 && single.title && single.title !== "Nouvelle recette") {
    const defaultIngs = getDefaultRecipeForDish(single.title)
    single.detailedIngredients = defaultIngs
    single.ingredients = defaultIngs.map((i) => i.name)
    single.isDefaultRecipe = true
    single.recipeSource = defaultIngs.length > 0 ? "default" : "none"
  } else {
    single.isDefaultRecipe = false
    single.recipeSource = single.detailedIngredients.length > 0 ? "extracted" : "none"
  }

  return {
    kind: "single",
    meals: [single],
    source: source ?? "text",
  }
}

export type ParsedWeekSlot = {
  date: string
  kind: "dejeuner" | "diner"
  mealName: string
}

const NO_INGREDIENT_PLACEHOLDER_REGEX =
  /^\(?\s*aucun\s+ingr[eé]dient\s+renseign[eé]\s*\)?$/i

const HORIZONTAL_SEPARATOR_REGEX = /^(?:-{3,}|={3,})$/

const RECIPE_MARKDOWN_HEADING_REGEX = /^#{1,3}\s+\S/

const RECIPE_SECTION_SUBHEADER_REGEX =
  /^(?:ingr[eé]dients?|pr[eé]paration|[eé]tapes?|instructions?|cuisson|progression|marche\s+à\s+suivre|repos|mat[eé]riel|ustensiles?|notes?|conseils?|astuces?)\b/i

const RECIPE_METADATA_LINE_REGEX =
  /^(?:pour\s+\d+|temps\s+de|pr[eé]paration\s*:|cuisson\s*:|repos\s*:|difficult[eé]|portions?\s*:|recette\s*:?$)/i

const RECIPE_INSTRUCTION_START_REGEX =
  /^(?:faire|m[eé]langer|couper|verser|enfourner|cuire|ajouter|pr[eé]chauffer|[eé]plucher|laver|mettre|laisser|servir|battre|chauffer|r[eé]server|incorporer|d[eé]couper|hacher|[eé]mincer|mixer|assaisonner|saler|poivrer)\b/i

function stripMarkdownWrapper(line: string): string {
  return line.trim().replace(/^[#*_\s]+|[#*_\s]+$/g, "").trim()
}

function isIngredientHeaderLine(line: string): boolean {
  return /^ingr[eé]dients?\b/i.test(stripMarkdownWrapper(line))
}

function isStopSectionLine(line: string): boolean {
  return /^(?:pr[eé]paration|[eé]tapes?|instructions?|cuisson|progression|marche\s+à\s+suivre)\b/i.test(
    stripMarkdownWrapper(line)
  )
}

function isRecipeMarkdownHeading(line: string): boolean {
  const trimmed = line.trim()
  if (!RECIPE_MARKDOWN_HEADING_REGEX.test(trimmed)) return false
  const cleaned = stripMarkdownWrapper(trimmed)
  if (!cleaned) return false
  return !RECIPE_SECTION_SUBHEADER_REGEX.test(cleaned)
}

function isCandidateTitleBeforeIngredients(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  if (/^[-*•+–—]/.test(trimmed) || /^\d+[.)\]]\s/.test(trimmed)) return false
  if (HORIZONTAL_SEPARATOR_REGEX.test(trimmed)) return false

  const cleaned = stripMarkdownWrapper(trimmed)
  if (cleaned.length < 2 || cleaned.length > 80) return false
  if (RECIPE_SECTION_SUBHEADER_REGEX.test(cleaned)) return false
  if (RECIPE_METADATA_LINE_REGEX.test(cleaned)) return false
  if (cleaned.includes(". ") || /[.!?]$/.test(cleaned)) return false
  if (RECIPE_INSTRUCTION_START_REGEX.test(cleaned)) return false
  return true
}

function normalizeBlockForSingleRecipeParser(lines: readonly string[]): string {
  const normalized: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (HORIZONTAL_SEPARATOR_REGEX.test(trimmed)) continue
    if (NO_INGREDIENT_PLACEHOLDER_REGEX.test(trimmed)) continue

    if (isIngredientHeaderLine(trimmed) || isStopSectionLine(trimmed)) {
      normalized.push(stripMarkdownWrapper(trimmed))
    } else {
      normalized.push(trimmed)
    }
  }
  return normalized.join("\n")
}

function splitLinesByIngredientHeaders(lines: readonly string[]): string[][] | null {
  const headerIndices: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (isIngredientHeaderLine(lines[i])) {
      headerIndices.push(i)
    }
  }
  if (headerIndices.length < 2) return null

  const splitPoints: number[] = [0]
  for (let h = 1; h < headerIndices.length; h++) {
    const headerIdx = headerIndices[h]
    const minSearchIdx = headerIndices[h - 1] + 1
    let splitIdx = headerIdx

    for (let cursor = headerIdx - 1; cursor >= minSearchIdx; cursor--) {
      const candidate = lines[cursor].trim()
      if (!candidate) continue
      if (RECIPE_METADATA_LINE_REGEX.test(stripMarkdownWrapper(candidate))) continue
      if (isCandidateTitleBeforeIngredients(candidate)) {
        splitIdx = cursor
      }
      break
    }

    const lastSplit = splitPoints[splitPoints.length - 1]
    if (splitIdx > lastSplit) {
      splitPoints.push(splitIdx)
    }
  }

  if (splitPoints.length < 2) return null

  const blocks: string[][] = []
  for (let i = 0; i < splitPoints.length; i++) {
    const start = splitPoints[i]
    const end = i + 1 < splitPoints.length ? splitPoints[i + 1] : lines.length
    blocks.push(lines.slice(start, end))
  }
  return blocks
}

function isJsonPayload(text: string): boolean {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*\r?\n?/i, "")
    .replace(/\r?\n?```$/i, "")
    .trim()
  if (!stripped.startsWith("{") || !stripped.endsWith("}")) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(stripped)
    return typeof parsed === "object" && parsed !== null
  } catch {
    return false
  }
}

function parseBlockAsLocalRecipe(
  blockLines: readonly string[],
  source: "text" | "image"
): ExtractedRecipe | null {
  const normalized = normalizeBlockForSingleRecipeParser(blockLines)
  if (!normalized) return null

  const parsed = parseSingleRecipe(normalized, source)
  if (
    !parsed.title ||
    isAiErrorOrRefusalLine(parsed.title) ||
    (parsed.title === "Nouvelle recette" && parsed.detailedIngredients.length === 0)
  ) {
    return null
  }

  return {
    ...parsed,
    source,
    isDefaultRecipe: false,
    recipeSource: parsed.detailedIngredients.length > 0 ? "extracted" : "none",
  }
}

/**
 * Extrait 1 à N recettes localement (sans appel IA) sans jamais inventer
 * d'ingrédients par défaut pour les plats sans ingrédients.
 */
export function extractRecipesFromTextLocal(
  rawText: string,
  source: "text" | "image" = "text"
): ExtractedMealBatch {
  const trimmed = rawText.trim()
  if (!trimmed || isJsonPayload(trimmed)) {
    return { kind: "single", meals: [], source }
  }

  if (source === "image" && isAiErrorOrRefusalText(trimmed)) {
    return { kind: "single", meals: [], source }
  }

  const rawLines = trimmed
    .split(/\r?\n/)
    .filter((line) => !isAiErrorOrRefusalLine(line))

  if (rawLines.length === 0) {
    return { kind: "single", meals: [], source }
  }

  // 1. Marqueurs explicites === PLAT : Titre ===
  const hasPlatMarkers = rawLines.some((line) => PLAT_MARKER_REGEX.test(line.trim()))
  if (hasPlatMarkers) {
    const blocks: { title: string; lines: string[] }[] = []
    let current: { title: string; lines: string[] } | null = null

    for (const line of rawLines) {
      const t = line.trim()
      const match = t.match(PLAT_MARKER_REGEX)
      if (match) {
        if (current) blocks.push(current)
        const rawTitle = match[1].replace(/[*#_]/g, "").trim()
        const cleanedTitle = cleanDishName(rawTitle) || displayName(rawTitle)
        current = { title: cleanedTitle, lines: [] }
        continue
      }
      if (!current) continue
      if (!t || NO_INGREDIENT_PLACEHOLDER_REGEX.test(t)) continue
      current.lines.push(t)
    }
    if (current) blocks.push(current)

    const meals: ExtractedRecipe[] = []
    for (const block of blocks) {
      if (!block.title || block.title.length < 2 || isAiErrorOrRefusalLine(block.title)) continue

      const normalizedBlock = normalizeBlockForSingleRecipeParser(block.lines)
      const parsed = normalizedBlock
        ? parseSingleRecipe(
            block.title.length >= 3 ? `${block.title}\n${normalizedBlock}` : normalizedBlock,
            source
          )
        : null

      const detailedIngredients = parsed?.detailedIngredients ?? []
      const ingredients = parsed?.ingredients ?? []

      meals.push({
        title: block.title,
        ingredients,
        detailedIngredients,
        source,
        isDefaultRecipe: false,
        recipeSource: detailedIngredients.length > 0 ? "extracted" : "none",
      })
    }

    return {
      kind: meals.length > 1 ? "list" : "single",
      meals,
      source,
    }
  }

  // 2. Frontières multi-recettes dans du texte brut
  // (a) >= 2 titres markdown (# / ## / ###) hors sous-sections
  const headingIndices: number[] = []
  for (let i = 0; i < rawLines.length; i++) {
    if (isRecipeMarkdownHeading(rawLines[i])) {
      headingIndices.push(i)
    }
  }

  if (headingIndices.length >= 2) {
    const meals: ExtractedRecipe[] = []
    for (let i = 0; i < headingIndices.length; i++) {
      const start = headingIndices[i]
      const end = i + 1 < headingIndices.length ? headingIndices[i + 1] : rawLines.length
      const recipe = parseBlockAsLocalRecipe(rawLines.slice(start, end), source)
      if (recipe) meals.push(recipe)
    }
    if (meals.length > 0) {
      return {
        kind: meals.length > 1 ? "list" : "single",
        meals,
        source,
      }
    }
  }

  // (b) Séparateurs horizontaux (--- / ===)
  if (rawLines.some((line) => HORIZONTAL_SEPARATOR_REGEX.test(line.trim()))) {
    const chunks: string[][] = []
    let currentChunk: string[] = []
    for (const line of rawLines) {
      if (HORIZONTAL_SEPARATOR_REGEX.test(line.trim())) {
        if (currentChunk.some((l) => l.trim().length > 0)) {
          chunks.push(currentChunk)
        }
        currentChunk = []
      } else {
        currentChunk.push(line)
      }
    }
    if (currentChunk.some((l) => l.trim().length > 0)) {
      chunks.push(currentChunk)
    }

    if (chunks.length >= 2) {
      const expandedBlocks: string[][] = []
      for (const chunk of chunks) {
        const subBlocks = splitLinesByIngredientHeaders(chunk)
        if (subBlocks) {
          expandedBlocks.push(...subBlocks)
        } else {
          expandedBlocks.push(chunk)
        }
      }

      const parsedMeals = expandedBlocks
        .map((block) => parseBlockAsLocalRecipe(block, source))
        .filter((meal): meal is ExtractedRecipe => meal !== null)

      if (parsedMeals.length >= 2) {
        return {
          kind: "list",
          meals: parsedMeals,
          source,
        }
      }
    }
  }

  // (c) >= 2 en-têtes "Ingrédients"
  const ingredientBlocks = splitLinesByIngredientHeaders(rawLines)
  if (ingredientBlocks) {
    const meals = ingredientBlocks
      .map((block) => parseBlockAsLocalRecipe(block, source))
      .filter((meal): meal is ExtractedRecipe => meal !== null)

    if (meals.length > 0) {
      return {
        kind: meals.length > 1 ? "list" : "single",
        meals,
        source,
      }
    }
  }

  // 3. Détection d'une liste simple de noms de plats sans ingrédients (sans découper les plats composés)
  const nonEmptyLines = rawLines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !HORIZONTAL_SEPARATOR_REGEX.test(line))

  const hasIngredientHeader = nonEmptyLines.some((line) => isIngredientHeaderLine(line))
  const hasStopSection = nonEmptyLines.some((line) => isStopSectionLine(line))

  if (!hasIngredientHeader && !hasStopSection && nonEmptyLines.length >= 2) {
    const candidateLines = nonEmptyLines.filter((line) => {
      const stripped = stripMarkdownWrapper(line)
      if (!stripped || HEADER_LINE_REGEX.test(stripped) || PREAMBLE_LINE_REGEX.test(stripped)) {
        return false
      }
      return stripped.length >= 2 && stripped.length <= 80 && !stripped.includes(". ")
    })

    const hasCommaIngredientsLine = candidateLines.some((line) => {
      if (!line.includes(",")) return false
      const parts = line.split(",")
      return (
        parts.length >= 3 ||
        parts.some((part) => extractIngredientQuantity(part.trim()) !== undefined)
      )
    })

    const firstHasBullet =
      candidateLines.length > 0 && /^[-*•+–—\d.)\]]/.test(candidateLines[0])
    const restAllHaveBullets =
      candidateLines.length >= 2 &&
      candidateLines.slice(1).every((line) => /^[-*•+–—\d.)\]]/.test(line))
    const looksLikeTitlePlusBulletedIngredients = !firstHasBullet && restAllHaveBullets

    let qtyCount = 0
    for (const line of candidateLines) {
      if (extractIngredientQuantity(line) !== undefined) {
        qtyCount++
      }
    }
    const hasFewOrNoQuantities =
      candidateLines.length > 0 &&
      (qtyCount === 0 || qtyCount / candidateLines.length < 0.25)

    if (
      !hasCommaIngredientsLine &&
      !looksLikeTitlePlusBulletedIngredients &&
      hasFewOrNoQuantities &&
      candidateLines.length >= 2
    ) {
      const meals: ExtractedRecipe[] = []
      const seenNorms = new Set<string>()
      for (const line of candidateLines) {
        const cleaned = cleanDishName(line)
        if (!cleaned || cleaned.length < 2) continue
        const norm = normalizeName(cleaned)
        if (!norm || seenNorms.has(norm)) continue
        seenNorms.add(norm)
        meals.push({
          title: cleaned,
          ingredients: [],
          detailedIngredients: [],
          source,
          isDefaultRecipe: false,
          recipeSource: "none",
        })
      }

      if (meals.length > 0) {
        return {
          kind: meals.length > 1 ? "list" : "single",
          meals,
          source,
        }
      }
    }
  }

  // 4. Recette unique avec ingrédients extraits
  const singleNormalized = normalizeBlockForSingleRecipeParser(rawLines)
  const singleParsed = parseSingleRecipe(singleNormalized, source)
  if (singleParsed.detailedIngredients.length > 0 && !isAiErrorOrRefusalLine(singleParsed.title)) {
    return {
      kind: "single",
      meals: [
        {
          ...singleParsed,
          source,
          isDefaultRecipe: false,
          recipeSource: "extracted",
        },
      ],
      source,
    }
  }

  // 5. Fallback plat(s) simple(s) sans ingrédients
  const fallbackMeals: ExtractedRecipe[] = []
  const seenFallbackNorms = new Set<string>()
  for (const line of nonEmptyLines) {
    const stripped = stripMarkdownWrapper(line)
    if (
      !stripped ||
      HEADER_LINE_REGEX.test(stripped) ||
      PREAMBLE_LINE_REGEX.test(stripped) ||
      RECIPE_SECTION_SUBHEADER_REGEX.test(stripped) ||
      stripped.length > 80 ||
      stripped.includes(". ") ||
      RECIPE_INSTRUCTION_START_REGEX.test(stripped)
    ) {
      continue
    }
    const cleaned = cleanDishName(line)
    if (!cleaned || cleaned.length < 2) continue
    const norm = normalizeName(cleaned)
    if (!norm || seenFallbackNorms.has(norm)) continue
    seenFallbackNorms.add(norm)
    fallbackMeals.push({
      title: cleaned,
      ingredients: [],
      detailedIngredients: [],
      source,
      isDefaultRecipe: false,
      recipeSource: "none",
    })
  }

  return {
    kind: fallbackMeals.length > 1 ? "list" : "single",
    meals: fallbackMeals,
    source,
  }
}

const DAY_NAME_TO_INDEX: Record<string, number> = {
  lundi: 0,
  mardi: 1,
  mercredi: 2,
  jeudi: 3,
  vendredi: 4,
  samedi: 5,
  dimanche: 6,
}

/**
 * Découpe un texte issu d'une photo ou d'un semainier texte pour l'assigner directement
 * aux créneaux midi/soir en suivant l'ordre chronologique des jours nommés.
 * Le premier jour est ancré à sa prochaine occurrence à partir de la date choisie.
 */
export function parsePlanningToWeekSlots(
  rawText: string,
  weekStartIso: string
): ParsedWeekSlot[] {
  const rawLines = rawText.split(/\r?\n/)
  const lines = normalizePlanningDayLines(rawLines, true)
  const results: ParsedWeekSlot[] = []
  const weekStart = parseISODate(weekStartIso)
  if (!weekStart) return []
  const startDayIndex = (weekStart.getDay() + 6) % 7

  const assignedPerDay: Record<number, { lunch?: boolean; dinner?: boolean }> = {}
  let currentDayIndex: number | null = null
  let dayOffset = 0

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || HEADER_LINE_REGEX.test(trimmed)) continue

    const match = trimmed.match(DAY_PREFIX_LINE_REGEX) ?? trimmed.match(DAY_STANDALONE_REGEX)
    if (match) {
      const dayName = match[1]?.toLowerCase()
      if (!dayName || !(dayName in DAY_NAME_TO_INDEX)) continue
      const dayIndex = DAY_NAME_TO_INDEX[dayName]
      if (currentDayIndex === null) {
        dayOffset = (dayIndex - startDayIndex + 7) % 7
      } else if (dayIndex !== currentDayIndex) {
        dayOffset += (dayIndex - currentDayIndex + 7) % 7
      }
      currentDayIndex = dayIndex

      const slotName = (match[2] || match[3])?.toLowerCase() ?? ""
      const dishName = cleanDishName(match[4] ?? "")
      if (!dishName || dishName.length < 2) continue

      const isLunch = /midi|d[eé]jeuner|matin/i.test(slotName)
      const isDinner = /soir|d[iî]ner/i.test(slotName)

      let kind: "dejeuner" | "diner" = "diner"
      if (isLunch) {
        kind = "dejeuner"
      } else if (isDinner) {
        kind = "diner"
      } else {
        // Pas de créneau spécifié : affecter au déjeuner d'abord, puis au dîner
        if (!assignedPerDay[dayOffset]?.lunch) {
          kind = "dejeuner"
        } else {
          kind = "diner"
        }
      }

      if (
        (kind === "dejeuner" && assignedPerDay[dayOffset]?.lunch) ||
        (kind === "diner" && assignedPerDay[dayOffset]?.dinner)
      ) {
        continue
      }

      const dateStr = toISODate(addDays(weekStart, dayOffset))
      if (!assignedPerDay[dayOffset]) assignedPerDay[dayOffset] = {}
      if (kind === "dejeuner") assignedPerDay[dayOffset].lunch = true
      else assignedPerDay[dayOffset].dinner = true

      results.push({
        date: dateStr,
        kind,
        mealName: dishName,
      })
    }
  }

  return results
}

/**
 * Extrait le titre et les ingrédients d'un texte libre de recette (rétrocompatibilité).
 */
export function extractRecipeFromText(rawText: string): ExtractedRecipe {
  const batch = extractMealsFromText(rawText)
  return batch.meals[0] || { title: "", ingredients: [], detailedIngredients: [], source: "text" }
}
/**
 * Extrait les données de recette depuis le HTML d'une page web (JSON-LD Recipe ou meta).
 */
export function extractRecipeFromHtml(html: string): ExtractedRecipe {
  // 1. Recherche de script JSON-LD avec type Recipe
  const jsonLdRegex = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null

  while ((match = jsonLdRegex.exec(html)) !== null) {
    try {
      const jsonText = match[1].trim()
      const data = JSON.parse(jsonText)

      const findRecipe = (obj: unknown): Record<string, unknown> | null => {
        if (!obj || typeof obj !== "object") return null
        if (Array.isArray(obj)) {
          for (const item of obj) {
            const found = findRecipe(item)
            if (found) return found
          }
          return null
        }
        const record = obj as Record<string, unknown>
        if (record["@type"] === "Recipe" || (Array.isArray(record["@type"]) && record["@type"].includes("Recipe"))) {
          return record
        }
        if (record["@graph"]) {
          return findRecipe(record["@graph"])
        }
        return null
      }

      const recipeObj = findRecipe(data)
      if (recipeObj) {
        const title = typeof recipeObj.name === "string" ? recipeObj.name.trim() : ""
        const rawIngs: string[] = []

        if (Array.isArray(recipeObj.recipeIngredient)) {
          for (const ing of recipeObj.recipeIngredient) {
            if (typeof ing === "string") rawIngs.push(ing)
          }
        }

        const cleanedIngs: string[] = []
        const detailedIngs: ExtractedIngredient[] = []
        const seenNorms = new Set<string>()

        for (const raw of rawIngs) {
          const parsedList = parseIngredientLine(raw)
          for (const parsed of parsedList) {
            const norm = normalizeName(parsed.name)
            if (!seenNorms.has(norm)) {
              seenNorms.add(norm)
              cleanedIngs.push(parsed.name)
              detailedIngs.push(parsed)
            }
          }
        }

        if (title && cleanedIngs.length > 0) {
          return {
            title: displayName(title),
            ingredients: cleanedIngs,
            detailedIngredients: detailedIngs,
            source: "json-ld",
          }
        }
      }
    } catch {
      // JSON-LD malformé, continuer vers le suivant
    }
  }

  // 2. Si pas de JSON-LD : recherche des balises meta OpenGraph ou title
  let title = ""
  const ogTitleMatch = html.match(/<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)
  if (ogTitleMatch?.[1]) {
    title = ogTitleMatch[1]
      .replace(/\s*[-|•]\s*(Marmiton|750g|CuisineAZ|Chefclub|Cuisine Actuelle|Recette).*$/i, "")
      .replace(/^recette\s*(de\s+la\s+|de\s+l['’]\s*|du\s+|des\s+|de\s+|d['’]\s*|:\s*)?/i, "")
      .trim()
  }

  if (!title) {
    const titleTagMatch = html.match(/<title\b[^>]*>([^<]+)<\/title>/i)
    if (titleTagMatch?.[1]) {
      title = titleTagMatch[1]
        .replace(/\s*[-|•]\s*(Marmiton|750g|CuisineAZ|Chefclub|Cuisine Actuelle|Recette).*$/i, "")
        .trim()
    }
  }

  // Nettoyage sommaire du corps texte pour le passer au parser texte
  const textContent = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")

  const parsed = extractRecipeFromText(textContent)
  return {
    title: title ? displayName(title) : parsed.title,
    ingredients: parsed.ingredients,
    detailedIngredients: parsed.detailedIngredients,
    source: "url",
  }
}
