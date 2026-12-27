/** Turns a finding into a saved request with a test that fails until the bug is fixed. */
import type { ApiRequest, Collection, Folder, RequestItem, RequestNode, Workspace } from '../../types';
import { addNode, getUniqueNodeName } from '../../utils/collection';
import type { Finding } from './types';

export const FINDINGS_FOLDER = 'Fuzz findings';

const code = 'pm.response.code';

/** What the server should do instead. */
export const testFor = (finding: Pick<Finding, 'type' | 'status'>): { name: string; check: string } => {
  switch (finding.type) {
    case 'accepts-invalid':
      return { name: 'Refuses the invalid input', check: `pm.expect(${code} >= 400 && ${code} < 500).to.be.true;` };
    case 'rejects-valid':
      return { name: 'Accepts input the spec allows', check: `pm.expect(${code} >= 200 && ${code} < 300).to.be.true;` };
    case 'no-auth':
      return { name: 'Asks for credentials', check: `pm.expect([401, 403]).to.include(${code});` };
    case 'undocumented':
      return { name: `Doesn't answer ${finding.status}`, check: `pm.expect(${code}).to.not.equal(${finding.status});` };
    default:
      // Contract problems are checked against the collection's spec on every send already.
      return { name: "Doesn't crash", check: `pm.expect(${code}).to.be.below(500);` };
  }
};

export const nameOf = (finding: Pick<Finding, 'title'>, requestName: string) => `${requestName} ${finding.title}`;

/**
 * Adds the finding to a "Fuzz findings" folder beside the request it came from, where it inherits
 * the same credentials and variables. The original's tests describe the working request, so they
 * aren't copied. Returns null when that request no longer exists.
 */
export const saveFinding = (
  workspace: Workspace,
  sourceId: string,
  finding: Finding,
  request: ApiRequest,
  newId: () => string
): { workspace: Workspace; item: RequestItem; folderId: string } | null => {
  const parentOf = (nodes: (Collection | RequestNode)[]): Collection | Folder | undefined => {
    for (const node of nodes) {
      if (node.type === 'request') continue;
      if (node.children.some((c) => c.id === sourceId)) return node;
      const deeper = parentOf(node.children);
      if (deeper) return deeper;
    }
    return undefined;
  };
  const parent = parentOf(workspace.collections);
  const source = parent?.children.find((c) => c.id === sourceId);
  if (!parent || !source) return null;

  let next = workspace;
  let folder: Collection | Folder | undefined =
    parent.name === FINDINGS_FOLDER ? parent : parent.children.find((c): c is Folder => c.type === 'folder' && c.name === FINDINGS_FOLDER);
  if (!folder) {
    folder = { id: newId(), type: 'folder', name: FINDINGS_FOLDER, children: [] };
    next = addNode(next, folder, parent.id);
  }
  const { name, check } = testFor(finding);
  const item: RequestItem = {
    id: newId(),
    type: 'request',
    name: getUniqueNodeName(folder.children, nameOf(finding, source.name)),
    request: { ...request, testScript: `// Found by fuzzing: ${finding.id}\npm.test(${JSON.stringify(name)}, () => {\n  ${check}\n});` },
    responses: [],
  };
  return { workspace: addNode(next, item, folder.id), item, folderId: folder.id };
};
