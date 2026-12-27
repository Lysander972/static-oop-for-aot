export class Diagnostic {
    ruleId;
    message;
    severity = 2;
    filePath;
    line;
    column;
    constructor(source, position, ruleId, message) {
        this.ruleId = ruleId;
        this.message = message;
        this.filePath = source.fileName;
        const { line, character } = source.getLineAndCharacterOfPosition(position);
        this.line = line + 1;
        this.column = character + 1;
    }
    static format(item) {
        return `${item.filePath}:${item.line}:${item.column}: error  ${item.message}  ${item.ruleId}`;
    }
}
