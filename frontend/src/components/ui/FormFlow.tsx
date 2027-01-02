import React, { useCallback } from "react";
import { handleEnterKey } from "../../lib/keyboard/enterFlow";

export { focusableFields, moveFocus } from "../../lib/keyboard/enterFlow";

export interface FormFlowProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Called when Enter is pressed on the last field. */
  onComplete?: () => void;
}

/**
 * A block of fields that is not a <form>. Enter moves through them like any
 * other form (see lib/keyboard/enterFlow); onComplete runs after the last one.
 */
export const FormFlow: React.FC<FormFlowProps> = ({ onComplete, onKeyDown, children, ...rest }) => {
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented) return;
      handleEnterKey(event.nativeEvent, { onComplete });
    },
    [onComplete, onKeyDown],
  );
  return (
    <div data-enter-scope {...rest} onKeyDown={handleKeyDown}>
      {children}
    </div>
  );
};

export default FormFlow;
