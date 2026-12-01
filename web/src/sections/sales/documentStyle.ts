export interface DocumentStyle {
 font:'serif'|'sans'; fontSize:number; titleSize:number;
 borders:boolean; borderWidth:number; borderColor:string;
}
export const DEFAULT_DOCUMENT_STYLE:DocumentStyle={font:'serif',fontSize:11,titleSize:17,borders:true,borderWidth:0.2,borderColor:'#333333'};
export function resolvedDocumentStyle(style?:Partial<DocumentStyle>):DocumentStyle{return {...DEFAULT_DOCUMENT_STYLE,...style};}
