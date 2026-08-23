import assert from "node:assert/strict";
import test from "node:test";

import { splitSqlStatements } from "./split-sql-statements.ts";

test("splits migration statements while preserving quoted semicolons", () => {
  const statements = splitSqlStatements(`
    CREATE TABLE example (value text DEFAULT ';');
    INSERT INTO example VALUES ('it''s;safe');
    -- a comment; is not a statement
    CREATE INDEX "index;name" ON example(value);
  `);

  assert.equal(statements.length, 3);
  assert.match(statements[0], /^CREATE TABLE/);
  assert.match(statements[1], /^INSERT INTO/);
  assert.match(statements[2], /^-- a comment;/);
});

test("keeps PostgreSQL dollar-quoted blocks intact", () => {
  const statements = splitSqlStatements(`
    DO $$
    BEGIN
      PERFORM ';';
    END $$;
    SELECT 1;
  `);

  assert.equal(statements.length, 2);
  assert.match(statements[0], /^DO \$\$/);
  assert.equal(statements[1], "SELECT 1;");
});

test("supports tagged dollar quotes and nested block comments", () => {
  const statements = splitSqlStatements(`
    SELECT $body$a;b$body$;
    /* outer; /* inner; */ done; */ SELECT 2;
  `);
  assert.equal(statements.length, 2);
});

test("rejects an unterminated migration", () => {
  assert.throws(() => splitSqlStatements("SELECT 'unfinished;"), /Unterminated SQL single_quote/);
});
