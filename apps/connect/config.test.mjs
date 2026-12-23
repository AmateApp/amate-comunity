import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectHost } from './config.mjs';

test('accepts one canonical HTTPS hostname for each connector', () => {
  assert.equal(connectHost('tailscale', 'https://amate.example.ts.net'), 'amate.example.ts.net');
  for (const provider of ['cloudflare', 'proxy']) {
    assert.equal(connectHost(provider, 'https://docs.example.org'), 'docs.example.org');
  }
});

test('rejects untrusted authorities, ambiguous issuers and invalid tailnet names', () => {
  for (const url of [undefined, 'http://docs.example.org', 'https://user@site.test', 'https://site.test/',
    'https://site.test/mcp', 'https://site.test?key=foo', 'https://site.test#hash', 'https://*.site.test',
    'https://localhost', 'https://app.localhost', 'https://127.0.0.1', 'https://[::1]', 'https://site.test:8080',
    'https://foo.example\n', 'https://bad_host.example', 'https://site.test.']) {
    assert.throws(() => connectHost('cloudflare', url));
  }
  assert.throws(() => connectHost('tailscale', 'https://docs.example.org'));
  assert.throws(() => connectHost('tailscale', 'https://ts.net'));
  assert.throws(() => connectHost('other', 'https://docs.example.org'));
});

test('LAN allows only exact private IPv4 HTTPS origins', () => {
  for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.50'])
    assert.equal(connectHost('lan', 'https://' + ip), ip);
  for (const ip of ['127.0.0.1', '0.0.0.0', '192.168.1.1:443', '172.32.1.1', '172.15.0.1',
    '8.8.8.8', '10.0.01.2', '10.0.0.1/', '10.0.0.1@site.test', '10.0.0.1.evil.test', '10.0.0.1\n', '[::1]'])
    assert.throws(() => connectHost('lan', 'https://' + ip));
  assert.throws(() => connectHost('lan', 'http://192.168.1.1'));
});
