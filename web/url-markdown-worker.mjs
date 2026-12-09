import { readUrlMarkdown, UrlMarkdownReadError } from './url-markdown.mjs';

// Keep outbound requests out of both the document and Node server.
self.onmessage = async ({ data }) => {
  try { self.postMessage({ file:await readUrlMarkdown(data) }); }
  catch (error) { self.postMessage(error instanceof UrlMarkdownReadError ? { readFailed:true } : { error:error.message }); }
};
