type SqlState =
  | { kind: "normal" }
  | { kind: "single_quote" }
  | { kind: "double_quote" }
  | { kind: "line_comment" }
  | { kind: "block_comment"; depth: number }
  | { kind: "dollar_quote"; tag: string };

function dollarQuoteTagAt(source: string, index: number): string | undefined {
  const match = source.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
  return match?.[0];
}

export function splitSqlStatements(source: string): string[] {
  const statements: string[] = [];
  let statement = "";
  let state: SqlState = { kind: "normal" };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    statement += character;

    if (state.kind === "line_comment") {
      if (character === "\n") state = { kind: "normal" };
      continue;
    }
    if (state.kind === "block_comment") {
      if (character === "/" && next === "*") {
        statement += next;
        index += 1;
        state = { kind: "block_comment", depth: state.depth + 1 };
      } else if (character === "*" && next === "/") {
        statement += next;
        index += 1;
        state = state.depth === 1
          ? { kind: "normal" }
          : { kind: "block_comment", depth: state.depth - 1 };
      }
      continue;
    }
    if (state.kind === "single_quote") {
      if (character === "'" && next === "'") {
        statement += next;
        index += 1;
      } else if (character === "'") {
        state = { kind: "normal" };
      }
      continue;
    }
    if (state.kind === "double_quote") {
      if (character === '"' && next === '"') {
        statement += next;
        index += 1;
      } else if (character === '"') {
        state = { kind: "normal" };
      }
      continue;
    }
    if (state.kind === "dollar_quote") {
      if (source.startsWith(state.tag, index)) {
        statement += state.tag.slice(1);
        index += state.tag.length - 1;
        state = { kind: "normal" };
      }
      continue;
    }

    if (character === "-" && next === "-") {
      statement += next;
      index += 1;
      state = { kind: "line_comment" };
    } else if (character === "/" && next === "*") {
      statement += next;
      index += 1;
      state = { kind: "block_comment", depth: 1 };
    } else if (character === "'") {
      state = { kind: "single_quote" };
    } else if (character === '"') {
      state = { kind: "double_quote" };
    } else if (character === "$") {
      const tag = dollarQuoteTagAt(source, index);
      if (tag) {
        statement += tag.slice(1);
        index += tag.length - 1;
        state = { kind: "dollar_quote", tag };
      }
    } else if (character === ";") {
      if (statement.trim()) statements.push(statement.trim());
      statement = "";
    }
  }

  if (state.kind !== "normal" && state.kind !== "line_comment") {
    throw new Error(`Unterminated SQL ${state.kind}`);
  }
  if (statement.trim()) statements.push(statement.trim());
  return statements;
}
