import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Folder, FolderOpen, ListMusic, Video } from 'lucide-react';
import type { FileEntry } from './types';
import './folder-tree.css';

interface FolderNode {
  path: string;
  name: string;
  parent: string;
  children: FolderNode[];
  audioCount: number;
  videoCount: number;
  fileCount: number;
}

interface FolderTreeProps {
  entries: FileEntry[];
  activePath: string | null;
  onSelect: (path: string | null) => void;
  mode: 'audio' | 'video' | 'files';
}

function makeTree(entries: FileEntry[]) {
  const nodes = new Map<string, FolderNode>();
  const roots: FolderNode[] = [];

  // Entries arrive in the same natural order as the actual folder scan.
  for (const entry of entries) {
    if (entry.type !== 'folder') continue;
    const node: FolderNode = {
      path: entry.path,
      name: entry.name,
      parent: entry.parent,
      children: [],
      audioCount: 0,
      videoCount: 0,
      fileCount: 0,
    };
    nodes.set(node.path, node);
    const parent = nodes.get(node.parent);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  for (const entry of entries) {
    if (entry.type === 'folder') continue;
    let parent = entry.parent;
    while (parent) {
      const node = nodes.get(parent);
      if (!node) break;
      node.fileCount++;
      if (entry.type === 'audio') node.audioCount++;
      if (entry.type === 'video') node.videoCount++;
      parent = node.parent;
    }
  }

  return { roots, nodes };
}

export default function FolderTree({ entries, activePath, onSelect, mode }: FolderTreeProps) {
  const { roots, nodes } = useMemo(() => makeTree(entries), [entries]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const initializedRoots = useRef(new Set<string>());

  useEffect(() => {
    const incoming = roots.map(node => node.path).filter(path => !initializedRoots.current.has(path));
    if (!incoming.length) return;
    for (const path of incoming) initializedRoots.current.add(path);
    setExpanded(current => new Set([...current, ...incoming]));
  }, [roots]);

  useEffect(() => {
    if (!activePath) return;
    setExpanded(current => {
      const next = new Set(current);
      let parent = nodes.get(activePath)?.parent;
      while (parent) {
        next.add(parent);
        parent = nodes.get(parent)?.parent;
      }
      return next;
    });
  }, [activePath, nodes]);

  const toggle = (path: string) => setExpanded(current => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });

  const renderNode = (node: FolderNode) => {
    const open = expanded.has(node.path);
    const selected = activePath === node.path;
    const ancestor = !!activePath && activePath.startsWith(`${node.path}/`);
    const count = mode === 'audio' ? node.audioCount : mode === 'video' ? node.videoCount : node.fileCount;
    return <li className="folder-tree-branch" key={node.path}>
      <div className={`folder-tree-row${selected ? ' selected' : ''}${ancestor ? ' ancestor' : ''}`}>
        {node.children.length ? <button
          type="button"
          className="folder-tree-toggle"
          onClick={() => toggle(node.path)}
          aria-label={`${open ? '收起' : '展开'} ${node.name}`}
          aria-expanded={open}
          title={`${open ? '收起' : '展开'}子文件夹`}
        ><ChevronRight size={13} className={open ? 'open' : ''} /></button> : <span className="folder-tree-toggle-spacer" aria-hidden="true" />}
        <button
          type="button"
          className="folder-tree-folder"
          onClick={() => onSelect(node.path)}
          aria-current={selected ? 'location' : undefined}
          aria-label={`${node.path}，包含 ${count} ${mode === 'audio' ? '条音轨' : mode === 'video' ? '个视频' : '个文件'}`}
          title={node.path}
        >
          {open || selected ? <FolderOpen size={15} /> : <Folder size={15} />}
          <span className="folder-tree-name">{node.name}</span>
          <small>{count}</small>
        </button>
      </div>
      {node.children.length > 0 && open && <ul className="folder-tree-level">{node.children.map(renderNode)}</ul>}
    </li>;
  };

  const total = entries.filter(entry => mode === 'audio' ? entry.type === 'audio' : mode === 'video' ? entry.type === 'video' : entry.type !== 'folder').length;
  return <aside className="folder-tree" aria-label="作品文件目录">
    <div className="folder-tree-label">文件目录</div>
    <button
      type="button"
      className={`folder-tree-root${activePath === null || activePath === '' ? ' selected' : ''}`}
      onClick={() => onSelect(null)}
      aria-current={activePath === null || activePath === '' ? 'location' : undefined}
    >
      {mode === 'video' ? <Video size={16} /> : <ListMusic size={16} />}
      <span>{mode === 'audio' ? '全部音轨' : mode === 'video' ? '全部视频' : '作品根目录'}</span>
      <small>{total}</small>
    </button>
    {roots.length > 0 && <ul className="folder-tree-level folder-tree-level-root">{roots.map(renderNode)}</ul>}
  </aside>;
}
