import React from 'react'
const AnimatedView = ({ children }: { children?: React.ReactNode }) =>
  React.createElement(React.Fragment, null, children)
export default { View: AnimatedView }
