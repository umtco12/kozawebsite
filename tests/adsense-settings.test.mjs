import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSettings } from '../db/settings-model.mjs';

const publisher = 'ca-pub-8257810988134211';
const source = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + publisher;
const code = '<script async src="' + source + '"\n    crossorigin="anonymous"></script>';

test('AdSense alanı Google kodundan veya doğrudan kimlikten yalnız yayıncıyı kaydeder', () => {
  const escaped = '\\<script async src="' + source.replace('https:', 'https\\:') + '"\\\n&#x20;    crossorigin="anonymous">\\</script>';
  const copied = '<script id="koza-adsense" crossorigin="anonymous" async="" src=\'' + source + '\'></script>';
  for (const input of [code, escaped, copied, '  ' + publisher + '  ']) {
    const result = validateSettings({ googleAdSenseId: input, googleAdSenseEnabled: true });
    assert.deepEqual(result.errors, {});
    assert.deepEqual(result.values, { googleAdSenseId: publisher, googleAdSenseEnabled: '1' });
  }
  assert.deepEqual(validateSettings({ googleAdSenseId: '', googleAdSenseEnabled: false }).values,
    { googleAdSenseId: '', googleAdSenseEnabled: '0' });
});

test('AdSense alanı değiştirilmiş kaynak, ek kod, hatalı kimlik ve eksik ayarları reddeder', () => {
  for (const input of [
    code.replace('https:', 'http:'), code.replace('.com/', '.com.example/'),
    code.replace('/js/', '/js/other/'), code.replace(publisher, publisher + '&x=1'),
    code.replace('anonymous', 'use-credentials'), code.replace('async', 'async onload="foo()"'),
    code.replace('async', 'async src="https://example.org"'), code.replace('></script>', '>foo()</script>'),
    code + code, '<script>alert(1)</script>', publisher.slice(0, -1), publisher + '1',
    ' '.repeat(4096) + code, [publisher], null,
  ]) {
    const result = validateSettings({ googleAdSenseId: input });
    assert.ok(result.errors.googleAdSenseId, String(input).slice(0, 100));
    assert.equal(result.values.googleAdSenseId, undefined);
  }
  assert.equal(validateSettings({ googleAdSenseEnabled: 'hatalı' }).valid, false);
  assert.equal(validateSettings({ googleAdSenseId: ' ', googleAdSenseEnabled: true }).valid, false);
  assert.equal(validateSettings({ googleTagManagerId: code }).valid, false);
});
