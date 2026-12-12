import React, { useId } from 'react'

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string
  error?: string
}

export const Input: React.FC<InputProps> = ({
  label,
  error,
  className = '',
  id,
  ...props
}) => {
  const generatedId = useId()
  const controlId = id || generatedId
  return (
  <div className="space-y-1">
    {label && (
      <label htmlFor={controlId} className="block text-sm font-medium text-gray-700">{label}</label>
    )}
    <input
      id={controlId}
      className={`w-full rounded-md border border-gray-300 min-h-11 px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent ${error ? 'border-red-500' : ''} ${className}`}
      {...props}
    />
    {error && <p className="text-xs text-red-500">{error}</p>}
  </div>
)
}
