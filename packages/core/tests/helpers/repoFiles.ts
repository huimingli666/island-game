declare const process: { cwd(): string };

interface FsLike {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: string): string;
  readdirSync(path: string): string[];
}

async function loadFs(): Promise<FsLike> {
  const moduleName = 'node:' + 'fs';
  return (await import(moduleName)) as FsLike;
}

async function locateDir(relativeCandidates: readonly string[]): Promise<string> {
  const fs = await loadFs();
  const cwd = process.cwd();
  for (const candidate of relativeCandidates) {
    const full = `${cwd}/${candidate}`;
    if (fs.existsSync(full)) return full;
  }
  throw new Error(`Unable to locate directory from cwd=${cwd}: ${relativeCandidates.join(', ')}`);
}

export async function loadGoldenJson<T>(fileName: string): Promise<T> {
  const fs = await loadFs();
  const dir = await locateDir(['../../tests/golden', 'tests/golden']);
  return JSON.parse(fs.readFileSync(`${dir}/${fileName}`, 'utf8')) as T;
}

export async function loadContentJson<T>(relativePath: string): Promise<T> {
  const fs = await loadFs();
  const dir = await locateDir(['../content', 'packages/content']);
  return JSON.parse(fs.readFileSync(`${dir}/${relativePath}`, 'utf8')) as T;
}

export async function loadAllContentNodes<T>(): Promise<T[]> {
  const fs = await loadFs();
  const dir = await locateDir(['../content/nodes', 'packages/content/nodes']);
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(`${dir}/${name}`, 'utf8')) as T);
}
