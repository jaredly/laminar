type Sample = {
    label: string;
    name: string;
    /** Modifier classes from editor.css, the same ones the editor adds to a name. */
    modifiers: string[];
    /** A function's name takes the function colors; a variable's takes the variable ones. */
    function?: true;
};

const variables: Sample[] = [
    { label: 'shared', name: 'name', modifiers: [] },
    { label: 'mut', name: 'total', modifiers: ['semantic-mutable'] },
    { label: 'lens', name: 'view', modifiers: ['semantic-lens'] },
    { label: 'mut lens', name: 'cursor', modifiers: ['semantic-lens', 'semantic-mutable'] },
    {
        label: 'own lens',
        name: 'file',
        modifiers: ['semantic-lens', 'semantic-mutable', 'semantic-owned'],
    },
];

const functions: Sample[] = [
    { label: 'pure function', name: 'double', modifiers: [], function: true },
    { label: 'effectful', name: 'say', modifiers: ['semantic-effectful'], function: true },
    { label: 'can throw', name: 'parse', modifiers: ['semantic-throwing'], function: true },
];

/**
 * The toggle for semantic colors, with a legend whose samples use the editor's classes. Pure
 * syntax has no coral: every binding there is `mut`, so the mutable samples drop their color.
 */
export function SemanticLegend({
    on,
    onToggle,
    pure,
}: {
    on: boolean;
    onToggle: (on: boolean) => void;
    pure: boolean;
}) {
    const sample = ({ label, name, modifiers, function: isFunction }: Sample) => {
        const shown = pure
            ? modifiers.filter((modifier) => modifier !== 'semantic-mutable')
            : modifiers;
        const base = isFunction ? 'semantic-function' : 'semantic-variable';
        return (
            <li key={label} className="semantic-legend-item">
                <span className={['semantic-sample', base, ...shown].join(' ')}>{name}</span>
                <span className="semantic-legend-label">{label}</span>
            </li>
        );
    };
    return (
        <div className={`semantic-bar${on ? '' : ' is-off'}`}>
            <label className="semantic-toggle">
                <input
                    type="checkbox"
                    checked={on}
                    onChange={(event) => onToggle(event.target.checked)}
                />
                Semantic colors
            </label>
            <div className="semantic-legend" aria-label="Semantic colors legend">
                <ul className="semantic-legend-group">{variables.map(sample)}</ul>
                <ul className="semantic-legend-group">{functions.map(sample)}</ul>
                {pure && (
                    <p className="semantic-legend-note">
                        Pure syntax has no coral: every binding is mutable.
                    </p>
                )}
            </div>
        </div>
    );
}
