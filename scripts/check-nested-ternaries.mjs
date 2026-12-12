import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let files = 0;
let nested = 0;
function scan(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) { scan(file); continue; }
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    files++;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node, parentConditional) {
      const conditional = ts.isConditionalExpression(node);
      if (conditional && parentConditional) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        console.log(`${file}:${line + 1}:${character + 1}`);
        nested++;
      }
      ts.forEachChild(node, child => visit(child, conditional || parentConditional));
    }
    visit(source, false);
  }
}
for (const path of ['src', 'electron', 'server/src']) scan(path);
console.log(`共扫描 ${files} 个文件，发现 ${nested} 处嵌套三元表达式。`);
process.exitCode = Number(nested > 0);
