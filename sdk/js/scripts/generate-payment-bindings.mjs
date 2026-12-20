import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as prettier from 'prettier';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const sdkRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(sdkRoot, '..', '..');
const specPath = path.join(sdkRoot, 'src', 'payments', 'contract-spec.json');
const outputDir = path.join(sdkRoot, 'src', 'payments', 'generated');
const checkOnly = process.argv.includes('--check');

const typeNames = {
  address: 'string',
  addressVec: 'string[]',
  bool: 'boolean',
  bytes32: 'string',
  commitmentStatus: 'CommitmentStatus',
  i128: 'bigint',
  optionAddress: 'string | undefined',
  optionU32: 'number | undefined',
  providerIdentity: '{ provider: string; version: number; code_hash: string }',
  symbol: 'string',
  u32: 'number',
  u64: 'bigint',
};

const encoders = {
  address: 'encodeAddress',
  addressVec: 'encodeAddressVec',
  bool: 'encodeBool',
  bytes32: 'encodeBytes32',
  commitmentStatus: 'encodeCommitmentStatus',
  i128: 'encodeI128',
  optionAddress: 'encodeOptionAddress',
  optionU32: 'encodeOptionU32',
  providerIdentity: 'encodeProviderIdentity',
  symbol: 'encodeSymbol',
  u32: 'encodeU32',
  u64: 'encodeU64',
};

const rustTypes = {
  address: 'Address',
  addressVec: 'Vec<Address>',
  bool: 'bool',
  bytes32: 'BytesN<32>',
  commitmentStatus: 'CommitmentStatus',
  i128: 'i128',
  optionAddress: 'Option<Address>',
  optionU32: 'Option<u32>',
  providerIdentity: 'ProviderIdentity',
  symbol: 'Symbol',
  u32: 'u32',
  u64: 'u64',
};

function assertSpec(spec) {
  if (spec.schemaVersion !== 1 || !spec.contracts) {
    throw new Error('Unsupported or malformed payment contract spec.');
  }

  for (const [contractName, contract] of Object.entries(spec.contracts)) {
    if (!Array.isArray(contract.methods)) {
      throw new Error(`${contractName} spec has no methods array.`);
    }
    const seenMethods = new Set();
    for (const method of contract.methods) {
      if (seenMethods.has(method.name)) {
        throw new Error(`Duplicate ${contractName} method: ${method.name}`);
      }
      seenMethods.add(method.name);
      const seenArgs = new Set();
      for (const arg of method.args) {
        if (!typeNames[arg.type] || !encoders[arg.type]) {
          throw new Error(`Unsupported ABI type ${arg.type} in ${contractName}.${method.name}.`);
        }
        if (seenArgs.has(arg.name)) {
          throw new Error(`Duplicate argument ${arg.name} in ${contractName}.${method.name}.`);
        }
        seenArgs.add(arg.name);
      }
    }
  }
}

function splitTopLevelArgs(argsText) {
  const args = [];
  let depth = 0;
  let start = 0;

  for (let index = 0; index < argsText.length; index += 1) {
    const char = argsText[index];
    if (char === '<' || char === '(' || char === '[') depth += 1;
    if (char === '>' || char === ')' || char === ']') depth -= 1;
    if (char === ',' && depth === 0) {
      args.push(argsText.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (argsText.slice(start).trim()) args.push(argsText.slice(start).trim());
  return args;
}

function findFunctionArgs(source, methodName) {
  const marker = new RegExp(`\\bpub\\s+fn\\s+${methodName}\\s*\\(`, 'g');
  const match = marker.exec(source);
  if (!match) throw new Error(`Contract source is missing public method ${methodName}.`);

  const openParen = source.indexOf('(', match.index);
  let depth = 1;
  let closeParen = openParen + 1;
  for (; closeParen < source.length && depth > 0; closeParen += 1) {
    if (source[closeParen] === '(') depth += 1;
    if (source[closeParen] === ')') depth -= 1;
  }
  if (depth !== 0) throw new Error(`Could not parse signature for ${methodName}.`);

  return splitTopLevelArgs(source.slice(openParen + 1, closeParen - 1))
    .map((argument) => {
      const parsed = argument.match(/^([a-z_][a-z0-9_]*)\s*:\s*(.+)$/s);
      if (!parsed) throw new Error(`Could not parse ${methodName} argument: ${argument}`);
      return { name: parsed[1], type: parsed[2].replace(/\s+/g, '') };
    })
    .filter((argument) => !(argument.name === 'env' && argument.type === 'Env'));
}

async function assertSourceInterface(spec) {
  for (const [contractName, contract] of Object.entries(spec.contracts)) {
    const sourcePath = path.join(repoRoot, contract.source);
    const source = await readFile(sourcePath, 'utf8');
    if (contract.contractVersion) {
      const version = source.match(/pub const PACT_CONTRACT_VERSION:\s*&str\s*=\s*"([^"]+)"/)?.[1];
      if (version !== contract.contractVersion) {
        throw new Error(
          `${contractName} contract version changed in ${contract.source}; refresh the ABI fixture.`,
        );
      }
    }
    for (const method of contract.methods) {
      const actual = findFunctionArgs(source, method.name);
      const expected = method.args.map((arg) => ({
        name: arg.name,
        type: rustTypes[arg.type],
      }));
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(
          `${contractName}.${method.name} no longer matches ${contract.source}; ` +
            `refresh the ABI fixture and generated bindings.`,
        );
      }
    }
  }

  for (const [enumName, definition] of Object.entries(spec.enums ?? {})) {
    const enumSource = await readFile(path.join(repoRoot, definition.source), 'utf8');
    const match = enumSource.match(
      new RegExp(`\\bpub\\s+enum\\s+${enumName}\\s*\\{([\\s\\S]*?)\\}`),
    );
    if (!match) throw new Error(`Contract source is missing enum ${enumName}.`);
    const actual = match[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, '').trim())
      .filter(Boolean)
      .map((line) => line.match(/^([A-Z][A-Za-z0-9_]*)\s*(?:=\s*\d+)?\s*,?$/)?.[1])
      .filter(Boolean);
    if (JSON.stringify(actual) !== JSON.stringify(definition.variants)) {
      throw new Error(
        `${enumName} variant order changed in ${definition.source}; refresh the ABI fixture.`,
      );
    }
  }
}

function render(contractName, contract) {
  const enumImports = new Set(
    contract.methods.flatMap((method) =>
      method.args.some((arg) => arg.type === 'commitmentStatus') ? ['CommitmentStatus'] : [],
    ),
  );
  const imports = [
    `import type { ContractCall } from '../../transaction.js';`,
    `import { ${[...new Set(contract.methods.flatMap((method) => method.args.map((arg) => encoders[arg.type])))].sort().join(', ')} } from '../../xdr.js';`,
    enumImports.size
      ? `import type { ${[...enumImports].join(', ')} } from '../../types.js';`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const apiType = `${contractName}BindingMap`;
  const functionTypes = contract.methods
    .map((method) => {
      const args = method.args.length
        ? `{ ${method.args.map((arg) => `${arg.name}: ${typeNames[arg.type]}`).join('; ')} }`
        : 'undefined';
      return `  ${JSON.stringify(method.name)}: (args${method.args.length ? '' : '?'}: ${args}) => ContractCall<${JSON.stringify(method.name)}>;`;
    })
    .join('\n');

  const functions = contract.methods
    .map((method) => {
      const encodings = method.args.map((arg) => `${encoders[arg.type]}(args.${arg.name})`);
      return `  ${JSON.stringify(method.name)}: (args${method.args.length ? '' : '?'}: ${method.args.length ? `{ ${method.args.map((arg) => `${arg.name}: ${typeNames[arg.type]}`).join('; ')} }` : 'undefined'}): ContractCall<${JSON.stringify(method.name)}> => ({\n    method: ${JSON.stringify(method.name)},\n    args: [${encodings.join(', ')}],\n  }),`;
    })
    .join('\n');

  return `/* Generated by scripts/generate-payment-bindings.mjs; do not edit. */
${imports}

export type ${apiType} = {
${functionTypes}
};

export const ${contractName}Bindings: ${apiType} = {
${functions}
};
`;
}

const spec = JSON.parse(await readFile(specPath, 'utf8'));
assertSpec(spec);
await assertSourceInterface(spec);
if (!checkOnly) await mkdir(outputDir, { recursive: true });

for (const [contractName, contract] of Object.entries(spec.contracts)) {
  const outputPath = path.join(outputDir, `${contractName.toLowerCase()}.ts`);
  const config = await prettier.resolveConfig(outputPath);
  const generated = await prettier.format(render(contractName, contract), { ...config, filepath: outputPath });
  if (checkOnly) {
    let existing;
    try {
      existing = await readFile(outputPath, 'utf8');
    } catch {
      throw new Error(`Missing generated binding ${path.relative(sdkRoot, outputPath)}.`);
    }
    if (existing.replace(/\r\n/g, '\n') !== generated) {
      throw new Error(`Stale generated binding: ${path.relative(sdkRoot, outputPath)}.`);
    }
  } else {
    await writeFile(outputPath, generated);
    console.log(`Generated ${path.relative(sdkRoot, outputPath)}`);
  }
}

if (checkOnly) console.log('Payment bindings match the checked-in source-interface fixture.');
