/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { Check, Circle, CircleDot, Minus } from 'lucide-react';
import { TodoStatus } from '../../../../../../../common/chatThreadServiceTypes.js';

const ICONS: Record<TodoStatus, typeof Check> = {
	completed: Check,
	in_progress: CircleDot,
	pending: Circle,
	cancelled: Minus,
};

const LABELS: Record<TodoStatus, string> = {
	completed: 'Done',
	in_progress: 'In progress',
	pending: 'To do',
	cancelled: 'Cancelled',
};

export const TodoStatusIcon = ({ status }: { status: TodoStatus }) => {
	const Icon = ICONS[status] ?? Circle;
	return <Icon size={14} strokeWidth={1.75} className='@@ot-todo-icon' data-status={status} role='img' aria-label={LABELS[status]} />;
};
