import { Disposable, IReference } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { IResolvedTextEditorModel, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { FileOperationError, FileOperationResult } from '../../../../platform/files/common/files.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';

type VoidModelType = {
	model: ITextModel | null;
	editorModel: IResolvedTextEditorModel | null;
};

export interface IVoidModelService {
	readonly _serviceBrand: undefined;
	initializeModel(uri: URI): Promise<void>;
	getModel(uri: URI): VoidModelType;
	getModelFromFsPath(fsPath: string): VoidModelType;
	getModelSafe(uri: URI): Promise<VoidModelType>;
	saveModel(uri: URI): Promise<void>;
	/** Let go of a file that was deleted, so that language servers close it and drop its errors. */
	releaseModel(uri: URI): void;

}

export const IVoidModelService = createDecorator<IVoidModelService>('voidVoidModelService');

class VoidModelService extends Disposable implements IVoidModelService {
	_serviceBrand: undefined;
	static readonly ID = 'voidVoidModelService';
	private readonly _modelRefOfURI: Record<string, IReference<IResolvedTextEditorModel>> = {};
	private readonly _loadingOfURI = new Map<string, Promise<void>>();

	constructor(
		@ITextModelService private readonly _textModelService: ITextModelService,
		@ITextFileService private readonly _textFileService: ITextFileService,
	) {
		super();
	}

	saveModel = async (uri: URI) => {
		await this._textFileService.save(uri, { // we want [our change] -> [save] so it's all treated as one change.
			skipSaveParticipants: true // avoid triggering extensions etc (if they reformat the page, it will add another item to the undo stack)
		})
	}

	/** Prefer uri.toString() as the cache key (stable across schemes); keep fsPath alias for callers. */
	private _key(uri: URI): string {
		return uri.toString();
	}

	// Other documents (the git side of a diff, a notebook cell) can have the fsPath of a file, and must not stand in for it.
	private _hasFsPathAlias(uri: URI): boolean {
		return uri.scheme === Schemas.file || uri.scheme === Schemas.vscodeRemote;
	}

	initializeModel = (uri: URI): Promise<void> => {
		const key = this._key(uri);
		if (key in this._modelRefOfURI || (this._hasFsPathAlias(uri) && uri.fsPath in this._modelRefOfURI)) {
			return Promise.resolve();
		}
		// Several features ask for a new file at the same moment. A second reference would never be released.
		let loading = this._loadingOfURI.get(key);
		if (!loading) {
			loading = this._loadModel(uri).finally(() => this._loadingOfURI.delete(key));
			this._loadingOfURI.set(key, loading);
		}
		return loading;
	};

	private _loadModel = async (uri: URI) => {
		const key = this._key(uri);
		const fsKey = uri.fsPath;
		try {
			const editorModelRef = await this._textModelService.createModelReference(uri);
			if (key in this._modelRefOfURI) { // someone else opened it in the meantime
				editorModelRef.dispose();
				return;
			}
			this._modelRefOfURI[key] = editorModelRef;
			// Legacy alias so getModelFromFsPath still works.
			if (this._hasFsPathAlias(uri)) this._modelRefOfURI[fsKey] = editorModelRef;
		} catch (e) {
			// Optional workspace files (e.g. `.orbitrules`) are often absent — treat as a
			// no-op so startup contributions don't throw unhandled rejections.
			if (e instanceof FileOperationError && e.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				return;
			}
			throw e;
		}
	};

	releaseModel = (uri: URI): void => {
		const ref = this._modelRefOfURI[this._key(uri)];
		delete this._modelRefOfURI[this._key(uri)];
		if (this._hasFsPathAlias(uri)) delete this._modelRefOfURI[uri.fsPath];
		ref?.dispose();
	};

	getModelFromFsPath = (fsPath: string): VoidModelType => {
		const editorModelRef = this._modelRefOfURI[fsPath];
		if (!editorModelRef) {
			return { model: null, editorModel: null };
		}

		const model = editorModelRef.object.textEditorModel;

		if (!model) {
			return { model: null, editorModel: editorModelRef.object };
		}

		return { model, editorModel: editorModelRef.object };
	};

	getModel = (uri: URI) => {
		const byUri = this._modelRefOfURI[this._key(uri)];
		if (byUri) {
			const model = byUri.object.textEditorModel;
			return { model: model ?? null, editorModel: byUri.object };
		}
		return this._hasFsPathAlias(uri) ? this.getModelFromFsPath(uri.fsPath) : { model: null, editorModel: null };
	}


	getModelSafe = async (uri: URI): Promise<VoidModelType> => {
		const key = this._key(uri);
		if (!(key in this._modelRefOfURI)) {
			await this.initializeModel(uri);
		}
		return this.getModel(uri);
	};

	override dispose() {
		super.dispose();
		// Keys may alias the same ref (uri.toString() + fsPath) — dispose once.
		const seen = new Set<IReference<IResolvedTextEditorModel>>();
		for (const ref of Object.values(this._modelRefOfURI)) {
			if (seen.has(ref)) {
				continue;
			}
			seen.add(ref);
			ref.dispose();
		}
	}
}

registerSingleton(IVoidModelService, VoidModelService, InstantiationType.Eager);
