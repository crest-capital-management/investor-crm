import ExcelJS from "exceljs";
import { askClaude, parseClaudeJson } from "@/lib/claude";
import type { KnownPeople } from "@/lib/ai-mask";
import { cellValueToString } from "@/lib/parse-spreadsheet";
import type { PortfolioAnalysis, PortfolioHolding } from "@/lib/portfolio-types";

// Keeps one request comfortably inside the model's limits and the host's time budget.
const MAX_TEXT_CHARS = 200_000;
// Gives up before the host would cut the request off, so the update shows a clear error.
const ANALYSIS_TIMEOUT_MS = 55_000;

export type PortfolioFileKind = "pdf" | "xlsx" | "csv" | "text";

export function portfolioFileKind(fileName: string, mimeType: string | null): PortfolioFileKind | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf") || mimeType === "application/pdf") return "pdf";
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".txt")) return "text";
  return null;
}

// A row or column label saying its numbers are phones or ids, which lib/ai-mask.ts must still see as they are.
const ID_LABEL = /\b(?:phone|mobile|mob|cell|tel|telephone|whatsapp|contact|aadhaa?r|uid|account|a\/c|acct|folio|client|demat|dp|bo|ucc)\b/i;

/**
 * A cell as text. Big whole numbers get Indian grouping (₹650 crore as
 * "6,50,00,00,000"), so lib/ai-mask.ts never mistakes an amount for a phone;
 * not in a row or column labelled as a phone or id, which must be hidden.
 */
function cellText(value: ExcelJS.CellValue, isId: boolean): string {
  if (!isId && typeof value === "number" && Number.isInteger(value) && Math.abs(value) >= 1e9) return value.toLocaleString("en-IN");
  return cellValueToString(value);
}

async function workbookToText(buffer: Buffer): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new Error("The Excel file could not be read. Please make sure it's a valid .xlsx file.");
  }
  const parts: string[] = [];
  for (const sheet of workbook.worksheets) {
    const lines: string[] = [];
    // Columns whose header says phone or id ("Mobile", "Aadhaar"), by column, with that header.
    const idColumns = new Map<number, string>();
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = row.values as ExcelJS.CellValue[];
      const filled: Array<{ col: number; value: ExcelJS.CellValue; text: string }> = [];
      values.forEach((value, col) => {
        const text = col > 0 && value !== null && value !== undefined ? cellValueToString(value).trim() : "";
        if (text) filled.push({ col, value, text });
      });
      const labels = new Map<number, string>();
      for (const { col, value, text } of filled) {
        if (typeof value !== "number" && ID_LABEL.test(text)) labels.set(col, text);
      }
      // A header row ("Sr. No. | Name | Mobile | Folio No", "Value as on 30-11-2026"): mostly words, no
      // numbers after the first column (a serial number may be one), and no id label with its value
      // next to it, which is a label and value pair ("Mobile | 98765 43210", "Client Code | ZX9911").
      const words = filled.filter(({ value, text }) => typeof value !== "number" && /\p{L}/u.test(text)).length;
      // A value is a number or a code with digits ("ZX9911", "98765 43210"), not words ("Value as on 30-11-2026").
      const looksLikeValue = ({ value, text }: { value: ExcelJS.CellValue; text: string }) =>
        typeof value === "number" || (/\d/.test(text) && !/\p{L}{3,}/u.test(text));
      const labelWithValue = filled.some(
        ({ col }, index) => labels.has(col) && index + 1 < filled.length && looksLikeValue(filled[index + 1]),
      );
      const isHeader =
        filled.length > 1 &&
        words * 2 > filled.length &&
        !filled.some(({ value }, index) => index > 0 && typeof value === "number") &&
        !labelWithValue &&
        // A row with digits under a column we already track is data ("1 | Rajesh | ABC1234 | …"); a serial
        // number in the first cell doesn't count.
        !filled.some(({ col, value, text }, index) => !(index === 0 && typeof value === "number") && idColumns.has(col) && /\d/.test(text));
      const cells: string[] = [];
      for (let col = 1; col < values.length; col += 1) {
        // Not in a header row itself, which starts a new table.
        const header = isHeader || labels.has(col) ? undefined : idColumns.get(col);
        const text = cellText(values[col], labels.size > 0 || header !== undefined);
        // The header in front ("Aadhaar: 1234…"), so lib/ai-mask.ts finds a value it knows only by its label.
        cells.push(header && text ? `${header}: ${text}` : text);
      }
      // A new header row starts a new table: its labels replace the old ones. Blank rows don't reset
      // anything (CAMS / KARVY statements leave single blank rows inside a table).
      if (isHeader) {
        idColumns.clear();
        for (const [col, label] of labels) idColumns.set(col, label);
      }
      if (cells.some((cell) => cell !== "")) lines.push(cells.join(" | "));
    });
    if (lines.length > 0) parts.push(`--- Sheet: ${sheet.name} ---\n${lines.join("\n")}`);
  }
  if (parts.length === 0) throw new Error("The Excel file does not contain any data.");
  return parts.join("\n\n");
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function cleanHoldings(value: unknown, direction: "desc" | "asc"): PortfolioHolding[] {
  if (!Array.isArray(value)) return [];
  const holdings: PortfolioHolding[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    const name = stringOrNull(row.name);
    if (!name) continue;
    holdings.push({
      name,
      ticker: stringOrNull(row.ticker),
      return_pct: numberOrNull(row.return_pct),
      detail: stringOrNull(row.detail),
    });
  }
  // Rank by the figure itself rather than trusting the model's ordering.
  holdings.sort((a, b) => {
    const left = a.return_pct ?? (direction === "desc" ? -Infinity : Infinity);
    const right = b.return_pct ?? (direction === "desc" ? -Infinity : Infinity);
    return direction === "desc" ? right - left : left - right;
  });
  return holdings.slice(0, 5);
}

function parseAnalysis(raw: string, hasPrevious: boolean): PortfolioAnalysis {
  // The prompt asks for JSON only; tolerate a ```json fence around it.
  const result = parseClaudeJson(raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  const aum = (result.aum ?? {}) as Record<string, unknown>;
  const returns = (result.returns ?? {}) as Record<string, unknown>;
  const changes = (result.changes_vs_previous ?? null) as Record<string, unknown> | null;

  return {
    aum: {
      value: numberOrNull(aum.value),
      display: stringOrNull(aum.display),
      currency: stringOrNull(aum.currency),
      as_of: stringOrNull(aum.as_of),
    },
    returns: {
      period: stringOrNull(returns.period),
      pct: numberOrNull(returns.pct),
      display: stringOrNull(returns.display),
    },
    top_gainers: cleanHoldings(result.top_gainers, "desc"),
    top_losers: cleanHoldings(result.top_losers, "asc"),
    summary: stringOrNull(result.summary) ?? "",
    changes_vs_previous:
      hasPrevious && changes
        ? {
            aum_delta_pct: numberOrNull(changes.aum_delta_pct),
            returns_delta_pct_points: numberOrNull(changes.returns_delta_pct_points),
            notes: stringOrNull(changes.notes),
          }
        : null,
    confidence_notes: stringOrNull(result.confidence_notes),
  };
}

/** Shown for a PDF: the server can't read a PDF's text, so it couldn't hide the personal details in it. */
export const PDF_NOT_SUPPORTED =
  "PDF statements can't be read by the AI any more (personal details in them can't be hidden). Please upload the Excel or CSV version, or paste the text.";

/**
 * Reads a portfolio / investor update and extracts AUM, returns, the top 5
 * gainers and bottom 5 losers, plus how it compares with the previous update.
 * Excel and CSV are flattened to text here; askClaude hides the personal
 * details in it (lib/ai-mask.ts) before it is sent. PDFs are not sent.
 */
export async function analyzePortfolioUpdate(args: {
  buffer: Buffer;
  fileName: string;
  mimeType: string | null;
  previousAnalysis: PortfolioAnalysis | null;
  previousLabel: string | null;
  /** The contact the statement belongs to: their name and company are hidden. */
  about: KnownPeople;
}): Promise<PortfolioAnalysis> {
  const kind = portfolioFileKind(args.fileName, args.mimeType);
  if (kind === "pdf") throw new Error(PDF_NOT_SUPPORTED);
  if (!kind) throw new Error("Unsupported file type. Please use Excel (.xlsx) or CSV, or paste the text.");

  const previous = args.previousAnalysis
    ? `\n\nPREVIOUS UPDATE (${args.previousLabel ?? "earlier"}) extracted figures, for comparison:\n${JSON.stringify({
        aum: args.previousAnalysis.aum,
        returns: args.previousAnalysis.returns,
      })}`
    : "";

  const instructions = `You are an analyst assistant for CREST Capital Management's investor CRM. The document below is an investor or portfolio update. Extract the key figures exactly as stated. NEVER invent or estimate a number: if a figure is not in the document, use null.

Respond with ONLY one JSON object in this shape:
{
  "aum": {"value": number|null (in the document's own currency units, full number, e.g. 12500000), "display": string|null (as written, e.g. "₹1.25 Cr"), "currency": string|null, "as_of": string|null (date or period as stated)},
  "returns": {"period": string|null (e.g. "FY26", "since inception", "1M"), "pct": number|null (percent, e.g. 14.2), "display": string|null (as written)},
  "top_gainers": up to 5 items {"name": string, "ticker": string|null, "return_pct": number|null, "detail": string|null (any other figure given, e.g. absolute P&L or weight)} ordered best first,
  "top_losers": up to 5 items in the same shape ordered worst first (negative returns first),
  "summary": string (2-3 short sentences: AUM, returns and what stands out),
  "changes_vs_previous": ${args.previousAnalysis ? `{"aum_delta_pct": number|null, "returns_delta_pct_points": number|null, "notes": string|null (one short sentence on what changed versus the previous update)}` : "null"},
  "confidence_notes": string|null (anything missing, ambiguous or assumed, e.g. "returns are for a different period than the previous update")
}
Gainers and losers must come from the holdings/stocks listed in the document, ranked by their stated return. If the document has no holdings-level returns, return empty arrays. If the document does not print a ticker, give the NSE trading symbol only when you are certain of it for that exact listed company; otherwise null. Never guess a ticker for ETFs or funds you are unsure of. When you write rupee amounts in text fields ("display", "detail", "summary", "notes"), use the Indian number system (lakh and crore grouping, e.g. ₹57,56,422 or ₹57.56 lakh), never millions or billions; keep the "value" number field a plain number.${previous}`;

  const text = kind === "xlsx" ? await workbookToText(args.buffer) : args.buffer.toString("utf8");
  if (!text.trim()) throw new Error("The file is empty.");
  const prompt = `${instructions}\n\nDOCUMENT CONTENT:\n${text.slice(0, MAX_TEXT_CHARS)}`;

  const generated = await askClaude({
    prompt,
    about: args.about,
    json: true,
    effort: "medium",
    timeoutMs: ANALYSIS_TIMEOUT_MS,
  });
  return parseAnalysis(generated, args.previousAnalysis !== null);
}
