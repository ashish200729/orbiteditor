/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { TodoItem } from '../../../../../../../common/chatThreadServiceTypes.js';
import { getTodoDisplayText, normalizeTodoList } from '../../../../../../../common/todoToolHelpers.js';
import { TextShimmer } from '../../../../util/TextShimmer.js';
import { getNextActiveTodo, getTodoProgress } from './todoState.js';
import { TodoRow } from './TodoRow.js';
import { CollapsibleSection } from '../../wrappers/CollapsibleSection.js';

export type TodoCompactCardProps = {
	todos: TodoItem[];
	/** "bubble" is the strip inside the user message, closed to the current item. "inline" is the list in the transcript. */
	variant?: 'bubble' | 'inline';
	defaultExpanded?: boolean;
	isStreaming?: boolean;
};

/** The to-do list: one line with the current item and "2/5", which opens to all of them. No box, no title. */
export const TodoCompactCard = ({ todos, variant = 'bubble', defaultExpanded = variant === 'inline', isStreaming = false }: TodoCompactCardProps) => {
	const [isExpanded, setIsExpanded] = useState(defaultExpanded);
	const list = useMemo(() => normalizeTodoList(todos), [todos]);

	if (list.length === 0) {
		return isStreaming ? <div className='@@ot-row'><TextShimmer duration={2} spread={2}>Writing the to-do list</TextShimmer></div> : null;
	}

	const { completed, total } = getTodoProgress(list);
	const current = getNextActiveTodo(list);
	const label = completed === total ? 'All to-dos done'
		: isExpanded ? 'To-dos'
			: current ? getTodoDisplayText(current) : 'To-dos';

	return (
		<div
			className='@@ot-todos'
			data-todo-card
			data-todo-variant={variant}
			// Inside the user bubble a click would otherwise open the message for editing.
			onClick={event => event.stopPropagation()}
			onKeyDown={event => event.stopPropagation()}
		>
			<button type='button' className='@@ot-row' onClick={() => setIsExpanded(v => !v)} aria-expanded={isExpanded}>
				<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
				<span className='truncate min-w-0'>{label}</span>
				<span className='@@ot-todo-count' aria-label={`${completed} of ${total} done`}>{completed}/{total}</span>
			</button>
			<CollapsibleSection isOpen={isExpanded} duration={0.18}>
				<div className='@@ot-todo-list'>
					{list.map(todo => <TodoRow key={todo.id} todo={todo} />)}
				</div>
			</CollapsibleSection>
		</div>
	);
};
