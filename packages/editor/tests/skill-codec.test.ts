import { describe, expect, it } from 'vitest';
import {
  createDocumentFromJson,
  decodeSkillText,
  editDocument,
  editSection,
  getDocumentBlockIds,
  inspectSkill,
  jsonDocument,
  readDocument,
  setSkillProperty,
  skillProperties,
  skillFileContent,
  type SkillFormat,
} from '../src';

const front =
  '---\nname: sample\ndescription: First\nlicense: MIT\ncustom: &vendor\n  flags: [α, β] # retain\nother: *vendor\n---';
const body =
  '# Intro\n\nA **visual** paragraph with <kbd>Esc</kbd>.\n\n| A | B |\n| --- | --- |\n| 一 | 2 |\n\n![diagram](assets/one.png)\n\n<div>inert</div>\n\nLater.';
describe('portable skill documents', () => {
  it('edits visual blocks, YAML and inert fragments under one revision', () => {
    const doc = createDocumentFromJson(decodeSkillText(front + '\n\n' + body, 'markdown'));
    const first = readDocument(doc),
      ids = getDocumentBlockIds(doc);
    expect(jsonDocument(doc).content!.map((n) => n.type)).toEqual([
      'skillProperties',
      'heading',
      'paragraph',
      'table',
      'skillImage',
      'skillSource',
      'paragraph',
    ]);
    expect(first.markdown).toContain('<kbd>Esc</kbd>');
    const next = first.markdown.replace('First', 'Human').replace('Later.', 'Revised.');
    editDocument(doc, first.revision, next, 'markdown');
    expect(getDocumentBlockIds(doc)).toEqual(ids);
    const updated = readDocument(doc);
    expect(updated.revision).not.toBe(first.revision);
    expect(updated.markdown).toContain('flags: [α, β] # retain');
    expect(updated.markdown).toContain('<div>inert</div>');
    expect(updated.markdown).toContain('assets/one.png');
    expect(inspectSkill(jsonDocument(doc), true).metadata.description).toBe('Human');
    const section = updated.sections.at(-1)!;
    editSection(doc, section.id, section.hash, section.markdown.replace('Revised.', 'Updated.'), 'markdown');
    expect(readDocument(doc).markdown).toContain('description: Human');
    expect(() => editDocument(doc, first.revision, 'obsolete', 'markdown')).toThrow();
    doc.destroy();
  });
  it('keeps complex sibling YAML source when changing one scalar, including an invalid draft', () => {
    const raw = setSkillProperty(front, 'description', 'multiline\nvalue');
    expect(skillProperties(raw).values.description).toBe('multiline\nvalue');
    expect(raw.slice(raw.indexOf('custom:'))).toBe(front.slice(front.indexOf('custom:')));
    const doc = createDocumentFromJson(decodeSkillText(raw, 'markdown'));
    const invalid = raw.replace('name: sample', 'name: [');
    editDocument(doc, readDocument(doc).revision, invalid, 'markdown');
    expect(inspectSkill(jsonDocument(doc), true).diagnostics.some((d) => d.severity === 'error')).toBe(true);
    expect(readDocument(doc).markdown).toBe(invalid);
    doc.destroy();
  });
  it('keeps inline images and unsupported instructions visible in their original paragraph', () => {
    const text = 'Before ![diagram](assets/a.png) after [x]{#attribute}';
    const json = decodeSkillText(text, 'markdown');
    expect(json.content?.map((node) => node.type)).toEqual(['paragraph']);
    expect(json.content?.[0]?.content?.map((node) => node.type)).toContain('skillInlineImage');
    expect(skillFileContent(json, 'markdown')).toContain('after [x]{#attribute}');
    expect(inspectSkill(json, false).links).toContain('assets/a.png');
    const quoted = '> ```amate\n> summary:: instruction\n> ```';
    const preserved = decodeSkillText(quoted, 'markdown');
    expect(preserved.content?.[0]?.type).toBe('skillSource');
    expect(skillFileContent(preserved, 'markdown')).toBe(quoted);
  });
  it('writes the literal text an agent should read, keeping only the escapes that carry meaning', () => {
    const portable = (text: string) => skillFileContent(decodeSkillText(text, 'markdown'), 'markdown');
    for (const text of [
      'Van Clief & McDermott, under ~60 lines',
      '# {NN}_{stage-name}',
      '- `{artifact}.md` -> `output/`',
      '| A | B |\n| --- | --- |\n| a much longer cell | `a  |  b` |'.replace('  |  ', ' '),
      '```sh\na &amp; b \\_ ----- | x\n```',
    ])
      expect(portable(text)).toBe(text);
    for (const text of ['\\_not emphasis\\_ & more', 'A literal &lt;div&gt; tag', 'An entity: &amp;amp;', 'Costs \\$5 or \\$6']) {
      const once = portable(text);
      const plain = (value: string) => decodeSkillText(value, 'markdown').content!.map((node) => node.content);
      expect(plain(once)).toEqual(plain(text));
      expect(portable(once)).toBe(once);
    }
    expect(portable('\\_not emphasis\\_ & more')).toContain('& more');
  });
  it('leaves a line for the body below the properties without adding it to the file', () => {
    const json = decodeSkillText(front, 'markdown', 'SKILL.md');
    expect(json.content?.map((node) => node.type)).toEqual(['skillProperties', 'paragraph']);
    expect(skillFileContent(json, 'markdown')).toBe(front);
  });
  it.each(['code'] as SkillFormat[])('keeps file text without a Markdown fence in %s', () => {
    const raw = 'print("雪")\r\n\n';
    const doc = createDocumentFromJson(decodeSkillText(raw, 'code', 'test.py'));
    expect(readDocument(doc).markdown).toBe(raw);
    doc.destroy();
  });
});
