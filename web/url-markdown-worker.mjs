import { readUrlMarkdown, UrlMarkdownSizeError } from './url-markdown.mjs';

// Keep outbound requests out of both the document and Node server.
self.onmessage = async ({ data }) => {
  try { self.postMessage({ file:await readUrlMarkdown(data) }); }
  catch (error) { self.postMessage({ failure:error instanceof UrlMarkdownSizeError ? 'url-markdown:size' : 'url-markdown:read' }); }
};
