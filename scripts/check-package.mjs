#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const normalize = (p) => p.replaceAll('\\', '/').replace(/^\.\//, '');

function iconPathsOf(icon, dir) {
	const values =
		typeof icon === 'string'
			? [icon]
			: icon && typeof icon === 'object'
				? [icon.light, icon.dark]
				: [];

	const resolved = [];
	for (const value of values) {
		if (typeof value === 'string' && value.startsWith('file:')) {
			const rel = value.slice('file:'.length);
			resolved.push(normalize(path.posix.join(dir, rel)));
		}
	}
	return resolved;
}

function exportedInstances(mod) {
	if (!mod || typeof mod !== 'object') return [];
	const instances = [];
	for (const exported of Object.values(mod)) {
		if (typeof exported === 'function') {
			try {
				instances.push(new exported());
			} catch {
				// Ignore helper functions that are not constructible classes
			}
		}
	}
	return instances;
}

export function checkPackageFiles({ pkg, packedPaths, loadModule }) {
	const packed = new Set(packedPaths.map(normalize));
	const errors = [];
	const seenMissing = new Set();

	const requirePacked = (relPath, reason) => {
		const target = normalize(relPath);
		if (!packed.has(target) && !seenMissing.has(target)) {
			seenMissing.add(target);
			errors.push(`missing required file (${reason}): ${target}`);
		}
	};

	for (const meta of ['package.json', 'README.md', 'LICENSE']) {
		requirePacked(meta, 'package metadata');
	}

	if (pkg.main) {
		requirePacked(pkg.main, 'package.json main');
	}

	const nodes = pkg.n8n?.nodes ?? [];
	const credentials = pkg.n8n?.credentials ?? [];

	if (nodes.length === 0) {
		errors.push('package.json n8n.nodes is empty');
	}
	if (credentials.length === 0) {
		errors.push('package.json n8n.credentials is empty');
	}

	for (const rawNodePath of nodes) {
		const nodePath = normalize(rawNodePath);
		requirePacked(nodePath, 'n8n.nodes');

		if (nodePath.endsWith('.node.js')) {
			requirePacked(nodePath.replace(/\.js$/, '.json'), 'node codex metadata');
		}

		if (packed.has(nodePath)) {
			const dir = path.posix.dirname(nodePath);
			let mod;
			try {
				mod = loadModule(nodePath);
			} catch (err) {
				errors.push(`failed to load node ${nodePath}: ${err.message}`);
				continue;
			}
			for (const instance of exportedInstances(mod)) {
				const icon = instance?.description?.icon;
				for (const iconPath of iconPathsOf(icon, dir)) {
					requirePacked(iconPath, `icon of ${nodePath}`);
				}
			}
		}
	}

	for (const rawCredPath of credentials) {
		const credPath = normalize(rawCredPath);
		requirePacked(credPath, 'n8n.credentials');

		if (packed.has(credPath)) {
			const dir = path.posix.dirname(credPath);
			let mod;
			try {
				mod = loadModule(credPath);
			} catch (err) {
				errors.push(`failed to load credential ${credPath}: ${err.message}`);
				continue;
			}
			for (const instance of exportedInstances(mod)) {
				for (const iconPath of iconPathsOf(instance?.icon, dir)) {
					requirePacked(iconPath, `icon of ${credPath}`);
				}
			}
		}
	}

	for (const packedPath of packed) {
		if (packedPath.endsWith('.tsbuildinfo')) {
			errors.push(`build cache should not be shipped in package: ${packedPath}`);
		}
	}

	return errors;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
	const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
	const pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
	const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
		cwd: rootDir,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	const [packInfo] = JSON.parse(raw);
	const packedPaths = (packInfo?.files ?? []).map((file) => file.path);

	const require = createRequire(import.meta.url);
	const errors = checkPackageFiles({
		pkg,
		packedPaths,
		loadModule: (relPath) => require(path.join(rootDir, relPath)),
	});

	if (errors.length > 0) {
		for (const error of errors) {
			console.error(`check-package: ${error}`);
		}
		process.exit(1);
	}

	console.log(
		`check-package: ${packedPaths.length} files verified (${packInfo.unpackedSize} bytes unpacked)`,
	);
}
