import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkPackageFiles } from '../scripts/check-package.mjs';

const PKG = {
	main: 'dist/nodes/Leapter/Leapter.node.js',
	n8n: {
		nodes: ['dist/nodes/Leapter/Leapter.node.js'],
		credentials: [
			'dist/credentials/LeapterApi.credentials.js',
			'dist/credentials/LeapterOAuth2Api.credentials.js',
		],
	},
};

const MODULES = {
	'dist/nodes/Leapter/Leapter.node.js': {
		Leapter: class {
			description = {
				icon: { light: 'file:leapter.svg', dark: 'file:leapter.dark.svg' },
			};
		},
	},
	'dist/credentials/LeapterApi.credentials.js': {
		LeapterApi: class {
			icon = { light: 'file:leapter.svg', dark: 'file:leapter.dark.svg' };
		},
	},
	'dist/credentials/LeapterOAuth2Api.credentials.js': {
		LeapterOAuth2Api: class {
			icon = { light: 'file:leapter.svg', dark: 'file:leapter.dark.svg' };
		},
	},
};

const COMPLETE_FILES = [
	'LICENSE',
	'README.md',
	'package.json',
	'dist/nodes/Leapter/Leapter.node.js',
	'dist/nodes/Leapter/Leapter.node.json',
	'dist/nodes/Leapter/leapter.svg',
	'dist/nodes/Leapter/leapter.dark.svg',
	'dist/credentials/LeapterApi.credentials.js',
	'dist/credentials/LeapterOAuth2Api.credentials.js',
	'dist/credentials/leapter.svg',
	'dist/credentials/leapter.dark.svg',
];

const loadModule = (relPath) => MODULES[relPath];

test('passes when all required node, credential, codex, icon and metadata files are packed', () => {
	const errors = checkPackageFiles({ pkg: PKG, packedPaths: COMPLETE_FILES, loadModule });
	assert.deepEqual(errors, []);
});

test('fails when a declared node or credential js file is missing from the package', () => {
	const withoutCred = COMPLETE_FILES.filter(
		(p) => p !== 'dist/credentials/LeapterOAuth2Api.credentials.js',
	);
	const errors = checkPackageFiles({ pkg: PKG, packedPaths: withoutCred, loadModule });
	assert.equal(errors.length, 1);
	assert.match(errors[0], /LeapterOAuth2Api\.credentials\.js/);
});

test('fails when the node codex json file is missing from the package', () => {
	const withoutCodex = COMPLETE_FILES.filter((p) => p !== 'dist/nodes/Leapter/Leapter.node.json');
	const errors = checkPackageFiles({ pkg: PKG, packedPaths: withoutCodex, loadModule });
	assert.equal(errors.length, 1);
	assert.match(errors[0], /Leapter\.node\.json/);
});

test('fails when a node or credential icon file is missing from the package', () => {
	const withoutIcons = COMPLETE_FILES.filter(
		(p) => p !== 'dist/nodes/Leapter/leapter.dark.svg' && p !== 'dist/credentials/leapter.svg',
	);
	const errors = checkPackageFiles({ pkg: PKG, packedPaths: withoutIcons, loadModule });
	assert.equal(errors.length, 2);
	assert.ok(errors.some((e) => e.includes('dist/nodes/Leapter/leapter.dark.svg')));
	assert.ok(errors.some((e) => e.includes('dist/credentials/leapter.svg')));
});

test('supports string icons as well as light/dark icon objects', () => {
	const stringIconModules = {
		...MODULES,
		'dist/nodes/Leapter/Leapter.node.js': {
			Leapter: class {
				description = { icon: 'file:single.svg' };
			},
		},
	};
	const errors = checkPackageFiles({
		pkg: PKG,
		packedPaths: COMPLETE_FILES,
		loadModule: (relPath) => stringIconModules[relPath],
	});
	assert.equal(errors.length, 1);
	assert.match(errors[0], /dist\/nodes\/Leapter\/single\.svg/);
});

test('fails when a TypeScript build cache (.tsbuildinfo) is included in the package', () => {
	const withCache = [...COMPLETE_FILES, 'dist/tsconfig.tsbuildinfo'];
	const errors = checkPackageFiles({ pkg: PKG, packedPaths: withCache, loadModule });
	assert.equal(errors.length, 1);
	assert.match(errors[0], /tsconfig\.tsbuildinfo/);
});

test('fails when package.json, README.md, or LICENSE is missing from the package', () => {
	const withoutReadme = COMPLETE_FILES.filter((p) => p !== 'README.md');
	const errors = checkPackageFiles({ pkg: PKG, packedPaths: withoutReadme, loadModule });
	assert.equal(errors.length, 1);
	assert.match(errors[0], /README\.md/);
});
