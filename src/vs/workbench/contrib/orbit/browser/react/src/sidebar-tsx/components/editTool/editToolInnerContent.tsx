/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { VoidDiffEditor } from '../../../util/inputs.js';
import { ChatMarkdownRender } from '../../../markdown/ChatMarkdownRender.js';
import { UnifiedDiffView } from './UnifiedDiffView.js';
import { StreamingCodeView } from './StreamingCodeView.js';
import { EditToolContentType } from './editToolDisplayData.js';
import { editToolStrings } from './editToolStrings.js';
import { TextShimmer } from '../../../util/TextShimmer.js';

export type EditToolInnerPhase = 'content' | 'empty-write' | 'loading';

export type EditToolInnerContentProps = {
	uri?: URI;
	type: EditToolContentType;
	code: string;
	oldString?: string;
	newString?: string;
	phase?: EditToolInnerPhase;
	loadingMessage?: string;
	/** Show unified diff (post-stream or committed) */
	showDiff?: boolean;
	/** Show plain streaming code instead of diff */
	useStreamingCode?: boolean;
	streamingText?: string;
	isStreamingCode?: boolean;
};

export const EditToolInnerContent = ({
	uri,
	type,
	code,
	oldString,
	newString,
	phase = 'content',
	loadingMessage,
	showDiff = false,
	useStreamingCode = false,
	streamingText = '',
	isStreamingCode = false,
}: EditToolInnerContentProps) => {
	if (phase === 'loading') {
		return <div className='@@ot-card-empty'><TextShimmer duration={2}>{loadingMessage ?? editToolStrings.generatingCode}</TextShimmer></div>;
	}

	if (phase === 'empty-write') {
		return <StreamingCodeView content="" isStreaming={isStreamingCode} emptyLabel={editToolStrings.emptyFile} />;
	}

	if (useStreamingCode) {
		return <StreamingCodeView uri={uri} content={streamingText} isStreaming={isStreamingCode} />;
	}

	const hasStrReplaceDiffContent = type === 'strReplace'
		&& (oldString !== undefined || newString !== undefined)
		&& ((oldString?.length ?? 0) > 0 || (newString?.length ?? 0) > 0);

	if (showDiff || hasStrReplaceDiffContent) {
		return (
			<UnifiedDiffView
				uri={uri}
				oldString={oldString ?? ''}
				newString={newString ?? ''}
				isComplete={!isStreamingCode}
			/>
		);
	}

	if (type === 'rewrite' && newString !== undefined) {
		if (newString.length === 0) {
			return <StreamingCodeView content="" isStreaming={false} emptyLabel={editToolStrings.emptyFile} />;
		}
		return (
			<UnifiedDiffView
				uri={uri}
				oldString=""
				newString={newString}
				isComplete={!isStreamingCode}
			/>
		);
	}

	if (type === 'strReplace' && oldString !== undefined && newString === undefined) {
		return <StreamingCodeView uri={uri} content={oldString} isStreaming={isStreamingCode} />;
	}

	if (type === 'legacy-diff') {
		if (useStreamingCode || isStreamingCode) {
			return <StreamingCodeView uri={uri} content={streamingText || code} isStreaming={isStreamingCode} />;
		}
		if (uri && code.trim().length > 0) {
			return (
				<VoidDiffEditor uri={uri} searchReplaceBlocks={code} />
			);
		}
		return <StreamingCodeView content={code} isStreaming={false} />;
	}

	return (
		<ChatMarkdownRender string={`\`\`\`\n${code}\n\`\`\``} codeURI={uri} chatMessageLocation={undefined} />
	);
};
