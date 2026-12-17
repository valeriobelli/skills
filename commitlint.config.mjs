// This repo writes plain imperative subjects ("Add code-review skill"), not Conventional Commits.
const subjectRules = {
  "header-capitalized": ({ header }) => [
    /^[A-Z]/.test(header ?? ""),
    'start the subject with a capital letter, e.g. "Add ..." or "Fix ..."',
  ],
  "header-no-type-prefix": ({ header }) => [
    !/^\w+(\([^)]*\))?!?: /.test(header ?? ""),
    'drop the "type(scope):" prefix; write an imperative subject instead',
  ],
};

export default {
  plugins: [{ rules: subjectRules }],
  rules: {
    "header-max-length": [2, "always", 72],
    "header-full-stop": [2, "never", "."],
    "header-trim": [2, "always"],
    "header-capitalized": [2, "always"],
    "header-no-type-prefix": [2, "always"],
    "body-leading-blank": [2, "always"],
    "footer-leading-blank": [2, "always"],
  },
};
