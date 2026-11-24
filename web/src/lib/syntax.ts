interface Token {
  kind: 'plain' | 'comment' | 'string' | 'keyword' | 'type' | 'number' | 'func';
  text: string;
}

export const TOKEN_CLASS: Record<Token['kind'], string> = {
  plain: 'text-syn-plain',
  comment: 'text-syn-comment italic',
  string: 'text-syn-string',
  keyword: 'text-syn-keyword',
  type: 'text-syn-type',
  number: 'text-syn-number',
  func: 'text-syn-func',
};

const KEYWORDS = new Set([
  'func',
  'return',
  'if',
  'else',
  'for',
  'range',
  'type',
  'struct',
  'interface',
  'package',
  'import',
  'defer',
  'go',
  'var',
  'const',
  'let',
  'async',
  'await',
  'export',
  'from',
  'try',
  'catch',
  'nil',
  'null',
  'undefined',
  'true',
  'false',
]);

const TYPES = new Set([
  'string',
  'error',
  'any',
  'int',
  'int64',
  'bool',
  'byte',
  'context',
  'time',
  'http',
  'fmt',
  'strings',
  'singleflight',
  'TokenPair',
  'TokenStore',
  'Service',
  'Middleware',
  'Session',
  'DiffFile',
  'DiffHunk',
]);

export function tokenizeCodeLine(line: string): Token[] {
  if (!line) return [{ kind: 'plain', text: '' }];

  const tokens: Token[] = [];
  let i = 0;

  const push = (kind: Token['kind'], text: string) => {
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) {
      prev.text += text;
    } else {
      tokens.push({ kind, text });
    }
  };

  while (i < line.length) {
    const ch = line[i];

    // Line comment //
    if (ch === '/' && line[i + 1] === '/') {
      push('comment', line.slice(i));
      break;
    }

    // String literal ("...", '...', `...`)
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\' && quote !== '`') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      push('string', line.slice(i, j));
      i = j;
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && /[0-9._xXa-fA-F]/.test(line[j])) j++;
      push('number', line.slice(i, j));
      i = j;
      continue;
    }

    // Identifier / keyword / type / function call
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (KEYWORDS.has(word)) {
        push('keyword', word);
      } else if (TYPES.has(word)) {
        push('type', word);
      } else if (line[j] === '(') {
        push('func', word);
      } else {
        push('plain', word);
      }
      i = j;
      continue;
    }

    push('plain', ch);
    i++;
  }

  return tokens;
}
