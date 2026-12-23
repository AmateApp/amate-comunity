import { codeLanguageId } from './code-languages';
import { common, createLowlight } from 'lowlight';
import ada from 'highlight.js/lib/languages/ada';
import apache from 'highlight.js/lib/languages/apache';
import applescript from 'highlight.js/lib/languages/applescript';
import asciidoc from 'highlight.js/lib/languages/asciidoc';
import basic from 'highlight.js/lib/languages/basic';
import clojure from 'highlight.js/lib/languages/clojure';
import cmake from 'highlight.js/lib/languages/cmake';
import coffeescript from 'highlight.js/lib/languages/coffeescript';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import elixir from 'highlight.js/lib/languages/elixir';
import elm from 'highlight.js/lib/languages/elm';
import erlang from 'highlight.js/lib/languages/erlang';
import excel from 'highlight.js/lib/languages/excel';
import fortran from 'highlight.js/lib/languages/fortran';
import fsharp from 'highlight.js/lib/languages/fsharp';
import gherkin from 'highlight.js/lib/languages/gherkin';
import glsl from 'highlight.js/lib/languages/glsl';
import gradle from 'highlight.js/lib/languages/gradle';
import groovy from 'highlight.js/lib/languages/groovy';
import handlebars from 'highlight.js/lib/languages/handlebars';
import haskell from 'highlight.js/lib/languages/haskell';
import http from 'highlight.js/lib/languages/http';
import julia from 'highlight.js/lib/languages/julia';
import latex from 'highlight.js/lib/languages/latex';
import lisp from 'highlight.js/lib/languages/lisp';
import matlab from 'highlight.js/lib/languages/matlab';
import nginx from 'highlight.js/lib/languages/nginx';
import nix from 'highlight.js/lib/languages/nix';
import ocaml from 'highlight.js/lib/languages/ocaml';
import pgsql from 'highlight.js/lib/languages/pgsql';
import powershell from 'highlight.js/lib/languages/powershell';
import prolog from 'highlight.js/lib/languages/prolog';
import protobuf from 'highlight.js/lib/languages/protobuf';
import scala from 'highlight.js/lib/languages/scala';
import scheme from 'highlight.js/lib/languages/scheme';
import stylus from 'highlight.js/lib/languages/stylus';
import vbscript from 'highlight.js/lib/languages/vbscript';
import verilog from 'highlight.js/lib/languages/verilog';
import vhdl from 'highlight.js/lib/languages/vhdl';
import vim from 'highlight.js/lib/languages/vim';
import x86asm from 'highlight.js/lib/languages/x86asm';

// Keep explicit choices separate from the small, bounded automatic detection set.
const lowlight = createLowlight({
  ...common,
  ada, apache, applescript, asciidoc, basic, clojure, cmake, coffeescript,
  dart, dockerfile, elixir, elm, erlang, excel, fortran, fsharp,
  gherkin, glsl, gradle, groovy, handlebars, haskell, http, julia,
  latex, lisp, matlab, nginx, nix, ocaml, pgsql, powershell,
  prolog, protobuf, scala, scheme, stylus, vbscript, verilog, vhdl,
  vim, x86asm,
});

const detectionLanguages = [
  'json', 'xml', 'javascript', 'typescript', 'python', 'bash', 'sql', 'yaml',
  'c', 'cpp', 'csharp', 'go', 'graphql', 'java', 'kotlin', 'lua', 'php', 'ruby', 'rust', 'swift',
];

type HighlightTree = ReturnType<typeof lowlight.highlight>;
type CodeToken = { text: string; className: string };
type HighlightedCode = { tokens: CodeToken[]; detected?: string };

function collectTokens(children: HighlightTree['children'], tokens: CodeToken[], className = '') {
  for (const child of children) {
    if (child.type === 'text') tokens.push({ text: child.value, className });
    if (child.type === 'element') {
      const classes = [className, ...(Array.isArray(child.properties.className) ? child.properties.className : [])];
      collectTokens(child.children, tokens, classes.filter(Boolean).join(' '));
    }
  }
}

export function highlightCode(source: string, language?: string | null): HighlightedCode {
  const id = language && codeLanguageId(language);
  const name = id === 'jsx' ? 'javascript' : id === 'tsx' ? 'typescript' : id === 'html' ? 'xml' : id === 'toml' ? 'ini' : id;
  // Auto detection runs multiple grammars. Bound its cost while typing.
  if (source.length > (name ? 50_000 : 10_000) || !source.trim() || (name && !lowlight.registered(name))) return { tokens: [] };

  try {
    // CSS selectors alone can score highly on ordinary function declarations.
    const subset = /:[^:{};\n]+[;}]/.test(source) || /^\s*@(?:charset|import|media|supports|keyframes)\b/m.test(source)
      ? [...detectionLanguages, 'css'] : detectionLanguages;
    // Small snippets can score below the multi-grammar threshold or tie with another language.
    const hint = name || (/^\s*(?:async\s+)?def\s+\w+\s*\([^()\n]*\)\s*(?:->\s*[^:\n]+)?\s*:/m.test(source) ? 'python'
      : /^\s*(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*:\s*[\w$]+/m.test(source) ? 'typescript'
      : /^\s*(?:(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=|console\.\w+\s*\()/m.test(source) ? 'javascript' : undefined);
    const tree = hint ? lowlight.highlight(hint, source) : lowlight.highlightAuto(source, { subset });
    if (!hint && (tree.data?.relevance ?? 0) < 2) return { tokens: [] };

    const tokens: CodeToken[] = [];
    collectTokens(tree.children, tokens);
    return { tokens, detected: name ? undefined : tree.data?.language };
  } catch {
    return { tokens: [] };
  }
}
