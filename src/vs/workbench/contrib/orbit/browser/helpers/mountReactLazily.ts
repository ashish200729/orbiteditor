/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';

type MountFn = (rootElement: HTMLElement, accessor: ServicesAccessor, props?: any) => { rerender: (props?: any) => void; dispose: () => void } | undefined;

export interface ILazyReactMount extends IDisposable {
	/** Renders with new props, or remembers them if the bundle has not arrived yet. */
	rerender(props?: any): void;
}

/**
 * Mounts a React bundle the first time it is needed. Each bundle holds its own copy of React and takes
 * tens of milliseconds to evaluate, so importing one statically slows every startup, including in
 * packaged builds, where esbuild inlines the `import()` but still evaluates it on demand.
 *
 * Disposing before the bundle arrives cancels the mount.
 */
export const mountReactLazily = (
	instantiationService: IInstantiationService,
	container: HTMLElement,
	loadMountFn: () => Promise<MountFn>,
	initialProps?: any,
): ILazyReactMount => {
	let props = initialProps;
	let disposed = false;
	let mounted: ReturnType<MountFn>;

	loadMountFn().then(mount => {
		if (disposed) {
			return;
		}
		mounted = instantiationService.invokeFunction(accessor => mount(container, accessor, props));
	}).catch(onUnexpectedError);

	return {
		rerender(newProps?: any) {
			props = newProps;
			mounted?.rerender(newProps);
		},
		dispose() {
			disposed = true;
			mounted?.dispose();
			mounted = undefined;
		},
	};
};
