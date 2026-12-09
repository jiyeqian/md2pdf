import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_URL_MARKDOWN_BYTES, readUrlMarkdown, urlMarkdownAddress } from '../web/url-markdown.mjs';

const link = 'https://files.example.org/docs/test.md';
const reply = (body, type = 'text/plain', headers = {}) =>
  async () => new Response(body, {headers:{'content-type':type, ...headers}});

test('public Markdown import omits credentials, rejects redirects, and allows embedded HTML', async () => {
  const md = '<p>嵌入片段</p>\n\n# 正文';
  const value = await readUrlMarkdown(link + '#heading', async (url, opts) => {
    assert.equal(url, link);
    assert.deepEqual(opts, {credentials:'omit',mode:'cors',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
    return new Response(md, {headers:{'content-type':'text/plain; charset=utf-8'}});
  });
  assert.deepEqual(value, {text:md, filename:'test.md'});
  assert.equal((await readUrlMarkdown('https://files.example.org/content', reply('# OK','text/markdown'))).filename,'链接导入.md');
});

test('refuses non-public-looking URLs, protocols, credentials and alternate ports', () => {
  for (const url of ['http://example.org/test.md','file:///tmp/test.md','https://127.1/test.md',
    'https://[::1]/test.md','https://example.org:8443/test.md','https://user:secret@example.org/test.md',
    'https://machine.local/test.md','https://localhost./test.md','https://test.home.arpa/test.md','https://machine/test.md']) {
    assert.throws(() => urlMarkdownAddress(url), /公开的 HTTPS/);
  }
});

test('rejects HTML mislabeled as Markdown, JSON, images and HTTP errors', async () => {
  await assert.rejects(readUrlMarkdown(link, reply('<!-- comment -->\n<!DOCTYPE html><html>login')), /返回的是网页/);
  await assert.rejects(readUrlMarkdown(link, reply('body','text/html')), /返回的是网页/);
  await assert.rejects(readUrlMarkdown('https://files.example.org/index.html', reply('<html>raw html')), /返回的是网页/);
  await assert.rejects(readUrlMarkdown(link, reply('{"name":"not md"}')), /只支持 Markdown/);
  await assert.rejects(readUrlMarkdown(link, reply('{"name":"not md"}','text/markdown')), /只支持 Markdown/);
  await assert.rejects(readUrlMarkdown(link, reply('%PDF-1.7','application/octet-stream')), /只支持 Markdown/);
  await assert.rejects(readUrlMarkdown(link, reply('image','image/png')), /只支持 Markdown/);
  await assert.rejects(readUrlMarkdown(link, async () => new Response('Not Found', {status:404})), /HTTP 404/);
  await assert.rejects(readUrlMarkdown(link, async () => { throw new TypeError('CORS'); }), /限制跨站访问/);
});

test('rejects empty, invalid UTF-8 and oversized streamed files', async () => {
  await assert.rejects(readUrlMarkdown(link, reply('  ')), /没有返回正文/);
  await assert.rejects(readUrlMarkdown(link, reply(Uint8Array.of(0xff))), /UTF-8/);
  await assert.rejects(readUrlMarkdown(link, reply('ok','text/plain',{'content-length':MAX_URL_MARKDOWN_BYTES+1})), /超过 2 MiB/);
  await assert.rejects(readUrlMarkdown(link, reply('x'.repeat(MAX_URL_MARKDOWN_BYTES+1))), /超过 2 MiB/);
});
