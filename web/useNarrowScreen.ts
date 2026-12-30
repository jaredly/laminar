import React from 'react';

/** Below this width the playground shows one screen at a time. */
const query = '(max-width: 850px)';

function subscribe(changed: () => void) {
    const media = window.matchMedia(query);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
}

export function useNarrowScreen() {
    return React.useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
