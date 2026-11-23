import { it, expect } from 'vitest';
import { clientBackgroundPatches, patchBackgroundUi } from './client-background-patch';
it('后台改写要求固定原包身份，不给未知脚本注入闭包', () => {
  expect(() => clientBackgroundPatches('async function zy(){}', 'content_main.js')).toThrow('身份');
  expect(() => patchBackgroundUi('function Ac(){}', 'function Ac(){}', 'popup.js')).toThrow('身份');
});
