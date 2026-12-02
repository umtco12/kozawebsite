import assert from "node:assert/strict";
import test from "node:test";
import { PostgresDatabase } from "../db/postgres-adapter.mjs";

const read = "SELECT title FROM articles WHERE id=$1";
const write = "UPDATE articles SET title=$1 WHERE id=$2";

// Model pg-native's synchronous calls, including a lost reply after a write.
// A fresh client has a distinct PostgreSQL session and transaction state.
function fixture({ onQuery, onConnect = () => {} }) {
  const queries = [];
  let sessions = 0;

  class Client {
    connectSync() {
      this.session = ++sessions;
      onConnect(this.session);
    }

    querySync(sql, values) {
      queries.push({ session: this.session, sql, values });
      onQuery(this.session, sql);
      return sql === read ? [{ title: "Koza" }] : [];
    }

    end() {}
  }

  const database = Object.create(PostgresDatabase.prototype);
  Object.assign(database, { Client, connectionString: "", client: new Client(), depth: 0 });
  database.client.connectSync();
  return { database, queries };
}

test("pg-native NULL bağlantısından sonra haber sorgusu yeni oturumda ayarları ve parametreleriyle çalışır", () => {
  const { database, queries } = fixture({
    onQuery(session, sql) {
      if (session === 1 && sql === read) throw new Error("connection pointer is NULL");
    },
  });
  assert.deepEqual(database.query(read, [27]), [{ title: "Koza" }]);
  const reads = queries.filter((query) => query.sql === read);
  assert.deepEqual(reads.map(({ session, values }) => [session, values]), [[1, [27]], [2, [27]]]);
  const setup = queries.filter((query) => query.session === 2).slice(0, -1);
  assert.match(setup.map(({ sql }) => sql).join(" "), /application_name.*statement_timeout.*lock_timeout/is);
});

test("bağlantı kesildiğinde sonucu belirsiz yazma ikinci kez gönderilmez", () => {
  const lostReply = new Error("server closed the connection unexpectedly");
  const { database, queries } = fixture({
    onQuery(session, sql) {
      if (session === 1 && sql === write) throw lostReply;
    },
  });
  assert.throws(() => database.query(write, ["Başlık", 27]), (error) => error === lostReply);
  database.query(read, [27]);
  assert.equal(queries.filter(({ sql }) => sql === write).length, 1);
  assert.equal(queries.at(-1).session, 2);
});

test("COMMIT yanıtı kaybolduğunda yeni oturuma COMMIT veya ROLLBACK gönderilmez", () => {
  const lostReply = new Error("server closed the connection unexpectedly");
  const { database, queries } = fixture({
    onQuery(session, sql) {
      if (session === 1 && sql === "COMMIT") throw lostReply;
    },
  });
  assert.throws(() => database.transaction(() => database.query(write, ["Başlık", 27]))(),
    (error) => error === lostReply);
  database.transaction(() => database.query(read, [27]))();
  assert.deepEqual(queries.filter(({ sql }) => /^(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/.test(sql))
    .map(({ session, sql }) => [session, sql]), [[1, "BEGIN"], [1, "COMMIT"], [2, "BEGIN"], [2, "COMMIT"]]);
});

test("iç işlemde kopan bağlantı dış işlemin kalan yazılarını yeni oturuma taşımaz", () => {
  const lost = new Error("connection pointer is NULL");
  const { database, queries } = fixture({
    onQuery(session, sql) {
      if (session === 1 && sql === read) throw lost;
    },
  });
  const inner = database.transaction(() => database.query(read, [27]));
  const outer = database.transaction(() => {
    assert.throws(inner);
    database.query(write, ["Başlık", 27]);
  });
  assert.throws(outer);
  assert.equal(queries.some(({ session, sql }) => session > 1 && sql === write), false);
  assert.deepEqual(database.query(read, [27]), [{ title: "Koza" }]);
  assert.equal(queries.at(-1).session, 2);
});

test("yeniden bağlantı ilk denemede kurulamazsa sonraki bağımsız istek toparlanır", () => {
  const { database, queries } = fixture({
    onConnect(session) {
      if (session === 2) throw new Error("connection refused");
    },
    onQuery(session, sql) {
      if (session === 1 && sql === read) throw new Error("connection pointer is NULL");
    },
  });
  assert.throws(() => database.query(read, [27]));
  assert.deepEqual(database.query(read, [27]), [{ title: "Koza" }]);
  assert.equal(queries.at(-1).session, 3);
});

test("normal SQL hatası bağlantıyı değiştirmez ve sorguyu tekrarlamaz", () => {
  const duplicate = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
  const { database, queries } = fixture({
    onQuery(_session, sql) {
      if (sql === write) throw duplicate;
    },
  });
  assert.throws(() => database.query(write, ["Başlık", 27]), (error) => error === duplicate);
  database.query(read, [27]);
  assert.deepEqual(queries.map(({ session, sql }) => [session, sql]), [[1, write], [1, read]]);
});

test("okuma tekrarında da bağlantı koparsa istek sonlanır, sonraki istek yeni oturum açar", () => {
  const { database, queries } = fixture({
    onQuery(session, sql) {
      if (session <= 2 && sql === read) throw new Error("connection pointer is NULL");
    },
  });
  assert.throws(() => database.query(read, [27]), /connection pointer is NULL/);
  assert.deepEqual(queries.filter(({ sql }) => sql === read).map(({ session }) => session), [1, 2]);
  assert.deepEqual(database.query(read, [27]), [{ title: "Koza" }]);
  assert.equal(queries.at(-1).session, 3);
});

test("bağlantı sağlamken iç işlemin SQL hatası yalnız kendi savepoint'ine döner", () => {
  const duplicate = Object.assign(new Error("duplicate key"), { code: "23505" });
  const { database, queries } = fixture({
    onQuery(_session, sql) {
      if (sql === write) throw duplicate;
    },
  });
  const inner = database.transaction(() => database.query(write, ["Başlık", 27]));
  const result = database.transaction(() => {
    assert.throws(inner, (error) => error === duplicate);
    return database.query(read, [27]);
  })();
  assert.deepEqual(result, [{ title: "Koza" }]);
  assert.equal(queries.every(({ session }) => session === 1), true);
  assert.ok(queries.some(({ sql }) => sql.startsWith("ROLLBACK TO SAVEPOINT")));
  assert.equal(queries.at(-1).sql, "COMMIT");
});
