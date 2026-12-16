'use strict';

/**
 * Registers VS Code lightbulb Quick Fix & Refactor actions powered by Gemini Edit.
 */
function registerCodeActions(vscode, context) {
  if (!vscode.languages?.registerCodeActionsProvider || !vscode.CodeAction || !vscode.CodeActionKind) {
    return null;
  }
  const provider = {
    provideCodeActions(document, range, actionContext) {
      if (document?.uri?.scheme !== 'file') return [];
      const config = vscode.workspace?.getConfiguration?.('geminiEdit',document.uri);
      const show = key => config?.get('visibility.lightbulb.'+key,true) !== false;
      if (!show('enabled')) return [];
      const actions = [];
      if (show('fix') && actionContext?.diagnostics?.length > 0) {
        const fix = new vscode.CodeAction('✦ Fix with Gemini Agent', vscode.CodeActionKind.QuickFix);
        fix.command = {
          command: 'geminiEdit.fixSelection',
          title: 'Fix with Gemini Agent',
          arguments: [document.uri, range]
        };
        actions.push(fix);
      }
      if (range && !range.isEmpty) {
        const explain = new vscode.CodeAction('✦ Explain with Gemini', vscode.CodeActionKind.QuickFix);
        explain.command = {
          command: 'geminiEdit.explainSelection',
          title: 'Explain with Gemini',
          arguments: [document.uri, range]
        };
        if (show('explain')) actions.push(explain);

        const refactor = new vscode.CodeAction('✦ Refactor with Gemini Agent', vscode.CodeActionKind.Refactor);
        refactor.command = {
          command: 'geminiEdit.refactorSelection',
          title: 'Refactor with Gemini Agent',
          arguments: [document.uri, range]
        };
        if (show('refactor')) actions.push(refactor);
      }
      return actions;
    }
  };
  const registration = vscode.languages.registerCodeActionsProvider(
    { scheme: 'file' },
    provider,
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Refactor] }
  );
  context?.subscriptions?.push(registration);
  return registration;
}

module.exports = { registerCodeActions };
