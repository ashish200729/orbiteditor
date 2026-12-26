/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';

/**
 * Text of an answer. This is not Tailwind's `prose`: its sibling and first-child rules made the
 * browser restyle the whole answer each time a block was added to the end of it.
 */
export const ProseWrapper = ({ children }: { children: React.ReactNode }) => <div className='@@ot-prose'>{children}</div>;
