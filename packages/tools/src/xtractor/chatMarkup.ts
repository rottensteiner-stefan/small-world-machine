import { escapeHtml } from "../common/escapeHtml.js";

/**
 * Renders the small markdown subset used in the chat (code blocks, inline code, bold, line breaks).
 * The input is escaped first, so the result is safe to assign to innerHTML.
 */
export function renderChatMarkup(rawText: string): string {
  const blocks: string[] = [];
  const withPlaceholders = escapeHtml(rawText).replace(
    /```([a-z]*)\n([\s\S]*?)```/g,
    (_match, _lang: string, code: string) => {
      const token = `<SWM_CODEBLOCK_${blocks.length}>`;
      blocks.push(`<pre><code>${code.replace(/\n/g, "<br/>")}</code></pre>`);
      return token;
    },
  );
  const formatted = withPlaceholders
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br/>");
  return formatted.replace(
    /<SWM_CODEBLOCK_(\d+)>/g,
    (_match, idx: string) => blocks[Number(idx)] ?? "",
  );
}
