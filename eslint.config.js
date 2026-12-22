import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'www/', 'android/'] },
  js.configs.recommended,
  { languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.serviceworker } } },
  { files: ['test/**', 'scripts/**', 'eslint.config.js'], languageOptions: { globals: globals.node } },
];
