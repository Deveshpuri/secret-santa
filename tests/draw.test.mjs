import test from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomCode, shuffle, validateAssignments, drawAssignments } from "../draw.js";

const ids = (n) => Array.from({ length: n }, (_, i) => `p${i}`);

test("valid draws for many sizes, repeated", () => {
  for (let n = 2; n <= 40; n++) {
    for (let k = 0; k < 50; k++) {
      const list = ids(n);
      assert.doesNotThrow(() => validateAssignments(list, drawAssignments(list)));
    }
  }
});

test("two people always swap", () => {
  for (let k = 0; k < 20; k++) assert.deepEqual(drawAssignments(["a", "b"]), { a: "b", b: "a" });
});

test("rejects fewer than 2 or duplicate ids", () => {
  assert.throws(() => drawAssignments(["a"]));
  assert.throws(() => drawAssignments([]));
  assert.throws(() => drawAssignments(["a", "a"]));
});

test("validator rejects bad assignments", () => {
  const l = ["a", "b", "c"];
  assert.throws(() => validateAssignments(l, { a: "a", b: "c", c: "b" }), /themself/);
  assert.throws(() => validateAssignments(l, { a: "b", b: "c", c: "b" }), /twice/);
  assert.throws(() => validateAssignments(l, { a: "b", b: "c" }), /wrong number/);
  assert.throws(() => validateAssignments(l, { a: "b", b: "c", c: "z" }), /unknown/);
});

test("shuffle keeps items and does not mutate input", () => {
  const src = ids(20);
  const copy = src.slice();
  const out = shuffle(src);
  assert.deepEqual(src, copy);
  assert.deepEqual(out.slice().sort(), copy.slice().sort());
});

test("randomInt stays in range and covers all values", () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = randomInt(7);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 7);
    seen.add(v);
  }
  assert.equal(seen.size, 7);
  assert.throws(() => randomInt(0));
});

test("randomCode uses the unambiguous alphabet", () => {
  for (let i = 0; i < 200; i++) assert.match(randomCode(16), /^[A-HJKMNP-Z2-9]{16}$/);
});

test("draw is not always the same", () => {
  const seen = new Set();
  for (let k = 0; k < 30; k++) seen.add(JSON.stringify(drawAssignments(ids(6))));
  assert.ok(seen.size > 5);
});
