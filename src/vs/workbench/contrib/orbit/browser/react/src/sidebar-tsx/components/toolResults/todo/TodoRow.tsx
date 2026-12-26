/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { TodoItem } from '../../../../../../../common/chatThreadServiceTypes.js';
import { getTodoDisplayText } from '../../../../../../../common/todoToolHelpers.js';
import { TodoStatusIcon } from './TodoStatusIcon.js';

type TodoRowProps = {
	todo: TodoItem;
	compact?: boolean;
	/** Makes the row a button. */
	onClick?: () => void;
};

export const TodoRow = ({ todo, onClick }: TodoRowProps) => {
	const text = getTodoDisplayText(todo);
	const content = <>
		<TodoStatusIcon status={todo.status} />
		<span title={text}>{text}</span>
	</>;
	return onClick
		? <button type='button' className='@@ot-todo' data-status={todo.status} onClick={onClick}>{content}</button>
		: <div className='@@ot-todo' data-status={todo.status}>{content}</div>;
};
