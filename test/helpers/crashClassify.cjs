// Preloaded (node -r) in a test to make the hook's JSON parsing throw, proving
// that an internal failure produces a deny instead of silently allowing.
const original = JSON.parse;
JSON.parse = function (...args) {
  const text = args[0];
  if (typeof text === "string" && text.includes('"tool_name"')) throw new Error("injected failure");
  return original.apply(this, args);
};
