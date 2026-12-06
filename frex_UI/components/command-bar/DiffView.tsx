/**
 * Visual diff viewer components for proposed edits.
 */
import type { Edit } from 'frex-shared';
import { diffStats, lineDiff, type DiffLine } from '@/lib/diff';
import { S } from './styles';

export function EditDiff({ edit }: { edit: Edit }) {
  const lines = lineDiff(edit.search, edit.replace);
  const { added, removed } = diffStats(lines);
  return (
    <div style={S.edit}>
      <div style={S.editHeader}>
        <span>{edit.file}</span>
        <span>
          <span style={{ color: '#4ade80' }}>+{added}</span>{' '}
          <span style={{ color: '#f87171' }}>−{removed}</span>
        </span>
      </div>
      <pre style={S.diff}>
        {lines.map((l, i) => (
          <DiffRow key={i} line={l} />
        ))}
      </pre>
    </div>
  );
}

export function DiffRow({ line }: { line: DiffLine }) {
  const style =
    line.kind === 'add' ? S.add : line.kind === 'del' ? S.del : S.same;
  const mark = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ';
  return (
    <div style={style}>
      <span style={S.mark}>{mark}</span>
      {line.text || ' '}
    </div>
  );
}
