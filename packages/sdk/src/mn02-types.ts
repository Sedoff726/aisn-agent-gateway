export type Mn02Dict = Record<string,unknown>;
export interface Mn02Helpers {
 decode58(s:string):Uint8Array;
 invalid(msg:string):never;
 malformed():never;
 obj(x:unknown):Mn02Dict;
 arr(x:unknown):unknown[];
 nat(x:unknown):number;
 amount(x:unknown):string;
 pubkey(x:unknown):string;
 txFailed(parent:Mn02Dict):boolean;
 text(x:unknown,max?:number):string;
}
export interface Mn02Context extends Mn02Helpers {
 rpc(method:string,params?:unknown[]):Promise<unknown>;
 slot(x:unknown):number;
 warn(w:string):void;
}
