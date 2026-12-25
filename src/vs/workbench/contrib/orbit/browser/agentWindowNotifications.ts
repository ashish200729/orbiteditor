/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Dimension } from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { NotificationsToasts } from '../../../browser/parts/notifications/notificationsToasts.js';
import { INotificationsModel, NotificationChangeType } from '../../../common/notifications.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import type { IAuxiliaryWindow } from '../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';

/**
 * The workbench paints notifications in the IDE window only, so a failed push or a finished "Apply to Local"
 * went unseen here. Show the ones raised while this window has focus here as well.
 */
export const showNotificationsInAgentWindow = (accessor: ServicesAccessor, aux: IAuxiliaryWindow, focusChat: () => void): IDisposable => {
	const store = new DisposableStore();
	const { model } = accessor.get(INotificationService) as INotificationService & { readonly model?: INotificationsModel };
	if (!model) {
		return store;
	}
	const layoutService = accessor.get(IWorkbenchLayoutService);
	const raisedHere = Event.filter(model.onDidChangeNotification, e =>
		e.kind !== NotificationChangeType.ADD || aux.window.document.hasFocus(), store);
	const localModel: INotificationsModel = {
		notifications: [],
		onDidChangeNotification: raisedHere,
		onDidChangeFilter: model.onDidChangeFilter,
		addNotification: notification => model.addNotification(notification),
		setFilter: filter => model.setFilter(filter),
		statusMessage: undefined,
		onDidChangeStatusMessage: Event.None,
		showStatusMessage: (message, options) => model.showStatusMessage(message, options),
	};
	// Closing a toast hands the focus to the active editor group, which is in the IDE window.
	const editorGroups = Object.create(accessor.get(IEditorGroupsService), { activeGroup: { value: { focus: focusChat } } }) as IEditorGroupsService;
	const scoped = store.add(accessor.get(IInstantiationService).createChild(new ServiceCollection([IEditorGroupsService, editorGroups])));
	const toasts = store.add(scoped.createInstance(NotificationsToasts, aux.container, localModel));

	const layout = () => toasts.layout(new Dimension(aux.window.innerWidth, aux.window.innerHeight));
	layout();
	store.add(aux.onDidLayout(layout));
	// It also follows the IDE window's size on its own; this listener runs after that one and corrects it.
	store.add(layoutService.onDidLayoutMainContainer(layout));
	return store;
};
