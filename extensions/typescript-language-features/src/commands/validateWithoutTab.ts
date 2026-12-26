/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import TypeScriptServiceClientHost from '../typeScriptServiceClientHost';
import { Lazy } from '../utils/lazy';
import { Command } from './commandManager';

/** Orbit: report errors for a file that the agent edits but that no tab shows. */
export class ValidateWithoutTabCommand implements Command {
	public readonly id = '_typescript.validateWithoutTab';

	public constructor(
		private readonly lazyClientHost: Lazy<TypeScriptServiceClientHost>
	) { }

	public execute(resource: vscode.Uri) {
		this.lazyClientHost.value.serviceClient.bufferSyncSupport.validateWithoutTab(vscode.Uri.from(resource));
	}
}
