/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Color, RGBA } from '../../../../../base/common/color.js';
import { diffInsertedLine, diffRemovedLine } from '../../../../../platform/theme/common/colors/editorColors.js';
import { registerColor } from '../../../../../platform/theme/common/colorUtils.js';


// editCodeService colors
const sweepBG = new Color(new RGBA(120, 120, 120, .1));
const highlightBG = new Color(new RGBA(100, 100, 100, .1));
const sweepIdxBG = new Color(new RGBA(120, 120, 120, .22));

export const rejectBorder = '1px solid rgb(142, 28, 39)'

const configOfBG = (color: Color) => {
	return { dark: color, light: color, hcDark: color, hcLight: color, }
}

// gets converted to --vscode-void-greenBG, see void.css, asCssVariable
registerColor('void.greenBG', diffInsertedLine, '', true);
registerColor('void.redBG', diffRemovedLine, '', true);
registerColor('void.sweepBG', configOfBG(sweepBG), '', true);
registerColor('void.highlightBG', configOfBG(highlightBG), '', true);
registerColor('void.sweepIdxBG', configOfBG(sweepIdxBG), '', true);
