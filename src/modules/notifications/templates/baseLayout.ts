interface BaseLayoutInput {
  title: string;
  bodyHtml: string;
  bodyText: string;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"]/g, (char) => HTML_ESCAPES[char]);

/** O título é escapado; `bodyHtml` é confiado ao chamador. */
export function renderBaseLayout({
  title,
  bodyHtml,
  bodyText,
}: BaseLayoutInput): { html: string; text: string } {
  const safeTitle = escapeHtml(title);

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
</head>
<body style="margin:0;padding:24px;background:#f2f2f2;font-family:Arial,Helvetica,sans-serif;color:#1f1f1f;">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:8px;overflow:hidden;">
<div style="background:#db1e2f;padding:16px 24px;color:#ffffff;font-size:20px;font-weight:bold;letter-spacing:2px;">L.E.I.</div>
<div style="padding:24px;">
<h1 style="margin:0 0 16px;font-size:20px;">${safeTitle}</h1>
${bodyHtml}
</div>
</div>
</body>
</html>`;

  return { html, text: `${title}\n\n${bodyText}` };
}
