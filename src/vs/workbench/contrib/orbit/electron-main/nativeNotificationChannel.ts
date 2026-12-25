/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// registered in app.ts

import { Notification } from 'electron';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Event } from '../../../../base/common/event.js';

export interface INativeNotificationParams {
	title: string;
	body: string;
}

export class NativeNotificationChannel implements IServerChannel {

	/** Electron drops the click handler of a notification that gets garbage collected. */
	private readonly shown = new Set<Notification>();

	listen(_: unknown, event: string): Event<any> {
		throw new Error(`Event not found: ${event}`);
	}

	async call(_: unknown, command: string, params: any): Promise<any> {
		switch (command) {
			case 'show':
				return this._showNotification(params);
			default:
				throw new Error(`Call not found: ${command}`);
		}
	}

	/** Resolves once the notification is gone: true when the user clicked it. */
	private _showNotification({ title, body }: INativeNotificationParams): Promise<boolean> {
		return new Promise(resolve => {
			const notification = new Notification({ title, body, urgency: 'normal' });
			const done = (clicked: boolean) => {
				this.shown.delete(notification);
				resolve(clicked);
			};
			notification.on('click', () => done(true));
			notification.on('close', () => done(false));
			notification.on('failed', () => done(false));
			this.shown.add(notification);
			notification.show();
		});
	}
}
