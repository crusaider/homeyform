// ESLint flat config. The rules beyond the recommended sets back the style CONTRIBUTING.md
// describes: no classes, no mutation of parameters, exhaustive switches, and a core that does no
// I/O and declares no `let`.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const noClasses = [
  { selector: 'ClassDeclaration', message: 'No classes: use functions and plain data.' },
  { selector: 'ClassExpression', message: 'No classes: use functions and plain data.' },
];

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'test/fixtures/'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: ['eslint.config.js'] } },
    },
    rules: {
      'no-restricted-syntax': ['error', ...noClasses],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-param-reassign': ['error', { props: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'array-callback-return': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // node:test's test() returns a promise the runner awaits itself.
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', name: 'test', package: 'node:test' }] },
      ],
    },
  },
  {
    // The pure core: no `let`, no I/O. Everything that touches the network, the disk, a child
    // process or the clock lives in src/shell.
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...noClasses,
        {
          selector: "VariableDeclaration[kind='let']",
          message: 'The core declares no `let`: use a const expression.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'The core does no I/O: move this to src/shell.' },
            { group: ['**/shell/**'], message: 'The core never imports the shell.' },
          ],
        },
      ],
    },
  },
  {
    // Tests edit the YAML they load through callbacks (editYaml(dir, file, (f) => { f.x = 1 })).
    files: ['test/**/*.ts'],
    rules: { 'no-param-reassign': ['error', { props: false }] },
  },
  {
    files: ['eslint.config.js'],
    ...tseslint.configs.disableTypeChecked,
  },
);
