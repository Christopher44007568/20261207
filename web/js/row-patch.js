export function rowSignature(row) {
  return JSON.stringify({
    id: row.id,
    title: row.title,
    status: row.status,
    group: row.group,
    updated: row.updated,
    selected: Boolean(row.selected),
  });
}

export function diffRows(previousRows, nextRows) {
  const previous = new Map(
    previousRows.map((row, index) => [row.id, { index, signature: rowSignature(row) }]),
  );
  const nextIds = new Set(nextRows.map((row) => row.id));
  const operations = [];
  let reused = 0;
  let updated = 0;
  let added = 0;
  let moved = 0;

  nextRows.forEach((row, index) => {
    const old = previous.get(row.id);
    if (!old) {
      added += 1;
      operations.push({ type: "add", id: row.id, index });
      return;
    }
    reused += 1;
    if (old.signature !== rowSignature(row)) {
      updated += 1;
      operations.push({ type: "update", id: row.id, index });
    }
    if (old.index !== index) {
      moved += 1;
      operations.push({ type: "move", id: row.id, index });
    }
  });

  let removed = 0;
  previousRows.forEach((row) => {
    if (!nextIds.has(row.id)) {
      removed += 1;
      operations.push({ type: "remove", id: row.id });
    }
  });

  return {
    operations,
    stats: {
      reused,
      updated,
      added,
      removed,
      moved,
      fullRefresh: false,
    },
  };
}

export function patchRows(container, rows, renderRow, updateRow) {
  const diff = diffRows(
    Array.from(container.children).map((node) => node.__rowData).filter(Boolean),
    rows,
  );
  const nodes = new Map();
  for (const node of container.children) {
    if (node.__rowData?.id) {
      nodes.set(node.__rowData.id, node);
    }
  }

  rows.forEach((row, index) => {
    let node = nodes.get(row.id);
    if (!node) {
      node = renderRow(row);
      node.__rowData = row;
      node.__rowSignature = rowSignature(row);
      nodes.set(row.id, node);
    } else if (node.__rowSignature !== rowSignature(row)) {
      updateRow(node, row);
      node.__rowData = row;
      node.__rowSignature = rowSignature(row);
    }
    const current = container.children[index] ?? null;
    if (current !== node) {
      container.insertBefore(node, current);
    }
  });

  for (const [id, node] of nodes) {
    if (!rows.some((row) => row.id === id)) {
      node.remove();
      nodes.delete(id);
    }
  }
  return diff.stats;
}
