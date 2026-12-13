export function kernel(input: ArrayLike<number>) {
    type Node = { key: number; left: number; right: number; height: number };
    const nodes = new Array<Node>(input.length);
    let next = 0,
        root = -1;
    const height = (i: number) => (i < 0 ? 0 : nodes[i].height);
    function update(i: number) {
        const node = nodes[i];
        node.height = 1 + Math.max(height(node.left), height(node.right));
    }
    function rotate(i: number, left: boolean) {
        const side = left ? 'right' : 'left',
            back = left ? 'left' : 'right';
        const j = nodes[i][side];
        nodes[i][side] = nodes[j][back];
        nodes[j][back] = i;
        update(i);
        update(j);
        return j;
    }
    function balance(i: number) {
        update(i);
        const { left, right } = nodes[i],
            delta = height(left) - height(right);
        if (delta > 1) {
            if (height(nodes[left].right) > height(nodes[left].left))
                nodes[i].left = rotate(left, true);
            return rotate(i, false);
        }
        if (delta < -1) {
            if (height(nodes[right].left) > height(nodes[right].right))
                nodes[i].right = rotate(right, false);
            return rotate(i, true);
        }
        return i;
    }
    function change(i: number, key: number, insert: boolean): number {
        if (i < 0) {
            if (!insert) return -1;
            nodes[next] = { key, left: -1, right: -1, height: 1 };
            return next++;
        }
        const node = nodes[i];
        if (key < node.key) node.left = change(node.left, key, insert);
        else if (key > node.key) node.right = change(node.right, key, insert);
        else if (insert) return i;
        else {
            if (node.left < 0) return node.right;
            if (node.right < 0) return node.left;
            let j = node.right;
            while (nodes[j].left >= 0) j = nodes[j].left;
            node.key = nodes[j].key;
            node.right = change(node.right, node.key, false);
        }
        return balance(i);
    }
    function audit(i: number, lo: number, hi: number): number {
        if (i < 0) return 0;
        const node = nodes[i];
        if (node.key <= lo || node.key >= hi) throw Error('AVL ordering');
        const a = audit(node.left, lo, node.key),
            b = audit(node.right, node.key, hi);
        if (Math.abs(a - b) > 1 || node.height !== 1 + Math.max(a, b)) throw Error('AVL height');
        return node.height;
    }
    return Array.from(input, (code) => {
        const key = Math.floor(code / 3) % 97,
            op = code % 3;
        let i = root;
        while (i >= 0 && nodes[i].key !== key)
            i = key < nodes[i].key ? nodes[i].left : nodes[i].right;
        if (op !== 1) root = change(root, key, op === 0);
        audit(root, -1, 97);
        return Number(i >= 0);
    });
}
