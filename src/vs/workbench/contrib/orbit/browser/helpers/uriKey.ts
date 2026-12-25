/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';

/**
 * The key a document has in the edit and command bar state. Files use their fsPath. Other documents can share the fsPath
 * of a file without being that file (the git side of a diff, the cells of a notebook), so they use the whole URI.
 */
export const uriKey = (uri: URI): string => FSPATH_SCHEMES.has(uri.scheme) ? uri.fsPath : uri.toString()

const FSPATH_SCHEMES = new Set<string>([Schemas.file, Schemas.vscodeRemote, Schemas.vscodeUserData, Schemas.untitled])
