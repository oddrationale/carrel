/**
 * The texts people see in the apps, from the syntax tree: what stands in JSX, and the strings and templates that read
 * like words. `…` stands for whatever is filled in. (What only programs or agents read is left out as well as it can be.)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export interface AppText {
  app: App;
  file: string;
  line: number;
  text: string;
}
export type App = keyof typeof FOLDERS;

const FOLDERS = {
  web: ['apps/web/src'],
  android: ['apps/mobile/src'],
  shared: ['packages/shared/src', 'packages/client/src', 'packages/reader/src'],
  server: ['apps/server/src/api', 'apps/server/src/lib', 'apps/server/src/services'],
  /** What Ask Carrel and other agents show the person before they do something */
  questions: ['apps/server/src/mcp'],
};
/** What these say is for agents and programs. */
const NOT_FOR_PEOPLE =
  /shared\/src\/(schemas|time-zone|version)\.ts$|client\/src\/no-langsmith\.ts$|server\/src\/(api\/openapi|lib\/(normalize|s3)|services\/(agent-reads|derived|editions|effects|short-ids|text))\.ts$/;

/** Arguments of these aren't shown: tools of the language, errors only a developer sees, and the API's description. */
const QUIET_CALL =
  /^(Error|TypeError|DOMException|RegExp|Set|BucketError|OAuthProblem|refuse|json|thin|require|fetch|useMedia|clsx|cn|sql|createRoute|safeSegment|bring)$|^(console|log|logger|z)\.|\.(log|describe|warn|debug|includes|startsWith|endsWith|indexOf|split|join|get|has|set|delete|run|all|exec|begin|query\w*|closest|matches\w*|matchMedia|\w+(Header|Item|Listener|Attribute))$/;
const QUIET_NAME =
  /^(class\w*|id|key|type|kind|href|to|role|d|viewBox|data-.*|test\w*|style|variant|size|icon|auto\w*|inputMode|enterKeyHint|rel|target|src|as|tone|method|accept\w*|htmlFor|fill|stroke\w*|transform|textAnchor|fontFamily|textContentType|preserveAspectRatio|layout|pattern|path|event|peopleOnly|description|summary|operationId|tags|headers?|Authorization|token_type|scope|sameSite|border|transition|animation|background\w*|gridTemplate\w*|contentType|channelId|error_description|display_name|client_name|aria-(?!label|description|valuetext).*)$/;
/** In a style, a query, a header, an address or a pattern */
const CODE =
  /[{};=\\<>]|\b[a-z]+_|\bno-(cache|store)\b|\b\w+\(|\dpx\b|^\(|^(https?:|[/.#@:-])|^(M\d|[a-z]+-|1px|bytes|delete from|begin|create|insert|isolation|noopener|pragma|select) |serif$|^[A-Z][a-z]+(-[A-Z][a-z]+)+$/;

export const wordsIn = (text: string): number => text.match(/[\p{L}\p{N}][^\s…]*/gu)?.length ?? 0;

/** Text of the string that an expression makes, or undefined when it makes none here */
function literal(n: ts.Expression): string | undefined {
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return literal(n.expression);
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isTemplateExpression(n))
    return n.head.text + n.templateSpans.map((s) => `…${s.literal.text}`).join('');
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [a, b] = [literal(n.left), literal(n.right)];
    return a === undefined && b === undefined ? undefined : `${a ?? '…'}${b ?? '…'}`;
  }
  return undefined;
}

/** A word in capitals, or several that aren't style classes */
function readsLikeWords(text: string): boolean {
  if (!/\p{L}{2}/u.test(text) || CODE.test(text)) return false;
  if (!text.includes(' ')) return /^…?\p{Lu}[\p{Ll}’-]+[….!?]*$/u.test(text);
  return /[.,?!](\s|$)|\p{Lu}/u.test(text) || !/(^|\s)-?[a-z]+(-[a-z0-9]+)+(\s|$)/.test(text);
}

/** What an element says when there is only text in it */
function wordsOf(n: ts.JsxChild): string | undefined {
  if (ts.isJsxText(n)) return n.text.replace(/\s+/g, ' ');
  if (ts.isJsxExpression(n)) return n.expression ? literal(n.expression) : '';
  if (!ts.isJsxElement(n)) return undefined;
  const all = n.children.map(wordsOf);
  return all.includes(undefined) ? undefined : all.join('');
}

export function textsIn(file: string, source: string): { line: number; text: string }[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: { line: number; text: string }[] = [];
  const add = (at: ts.Node, raw: string, sure = false) => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!(sure ? /\p{L}/u.test(text) : readsLikeWords(text))) return;
    found.push({ line: tree.getLineAndCharacterOfPosition(at.getStart()).line + 1, text });
  };

  /** Text with what stands in it, up to the next element that isn't part of the sentence */
  const inJsx = (children: readonly ts.JsxChild[]) => {
    let text = '';
    let at: ts.Node | undefined;
    const sentence = children.some((c) => ts.isJsxText(c) && /\p{L}/u.test(c.text));
    const end = () => {
      if (at) add(at, text, true);
      [text, at] = ['', undefined];
    };
    for (const c of children) {
      let more = '…';
      if (ts.isJsxText(c)) {
        // Line breaks in the source aren't on the screen.
        more = c.text.replace(/^\s*\n\s*|\s*\n\s*$/g, '').replaceAll('&nbsp;', ' ');
      } else if (ts.isJsxExpression(c)) {
        if (!c.expression) continue;
        more = literal(c.expression) ?? '…';
        inside(c.expression);
      } else {
        const tag = ts.isJsxElement(c) ? c.openingElement.tagName.getText() : '';
        if (!/^(a|b|strong|em|span|Link|Text|code)$/.test(tag)) end();
        // A word in bold is part of its sentence. Without text around them, they are texts of their own.
        const words = sentence ? wordsOf(c) : undefined;
        if (words === undefined) visit(c);
        else more = words;
      }
      if (more !== '…' && /\p{L}/u.test(more)) at ??= c;
      text += more;
    }
    end();
  };
  /** What is filled in, without the string around it */
  const inside = (n: ts.Expression): void => {
    if (ts.isStringLiteralLike(n)) return;
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return inside(n.expression);
    if (ts.isTemplateExpression(n)) return n.templateSpans.forEach((s) => visit(s.expression));
    if (ts.isBinaryExpression(n) && literal(n) !== undefined)
      return [n.left, n.right].forEach(inside);
    visit(n);
  };

  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n)) return;
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    if (ts.isTaggedTemplateExpression(n)) return;
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      if (ts.isJsxElement(n)) visit(n.openingElement);
      return inJsx(n.children);
    }
    if ((ts.isJsxAttribute(n) || ts.isPropertyAssignment(n)) && n.initializer) {
      const quiet = QUIET_NAME.test(n.name.getText().replace(/^'|'$/g, ''));
      const value = n.initializer;
      // (A quiet one can still have something in it that isn't, such as an element.)
      if (!quiet) return visit(value);
      const own = ts.isJsxExpression(value) ? value.expression : (value as ts.Expression);
      if (own && literal(own) === undefined && !ts.isConditionalExpression(own)) visit(own);
      return;
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      visit(n.expression);
      const quiet = QUIET_CALL.test(n.expression.getText());
      n.arguments?.forEach((a) => (quiet && literal(a) !== undefined ? undefined : visit(a)));
      return;
    }
    if (ts.isBinaryExpression(n) && /^[!=]==?$/.test(n.operatorToken.getText())) return;
    if (ts.isCaseClause(n)) return n.statements.forEach(visit);
    if (ts.isElementAccessExpression(n)) return visit(n.expression);
    const text = ts.isExpression(n) ? literal(n) : undefined;
    if (text === undefined) return ts.forEachChild(n, visit);
    add(n, text);
    inside(n as ts.Expression);
  };
  /** The rest of these files is for agents. */
  const questionsIn = (n: ts.Node): void => {
    const words = ts.isPropertyAssignment(n) && n.name.getText() === 'words' && n.initializer;
    if (words && ts.isArrayLiteralExpression(words)) visit(words);
    else ts.forEachChild(n, questionsIn);
  };
  if (/\/mcp\/(?!agree\.ts$)/.test(file)) questionsIn(tree);
  else visit(tree);
  return found;
}

/** Whether the file, by its path in the repository, is one with texts for people */
export const isForPeople = (file: string): boolean =>
  Object.values(FOLDERS).some((all) => all.some((folder) => file.startsWith(`${folder}/`))) &&
  /\.tsx?$/.test(file) &&
  !NOT_FOR_PEOPLE.test(file);

export const appTexts = (root: string): AppText[] =>
  (Object.keys(FOLDERS) as App[]).flatMap((app) =>
    FOLDERS[app].flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
        .map((f) => `${folder}/${f}`)
        .filter(isForPeople)
        .sort()
        .flatMap((file) =>
          textsIn(file, readFileSync(join(root, file), 'utf8')).map((t) => ({ app, file, ...t })),
        ),
    ),
  );
