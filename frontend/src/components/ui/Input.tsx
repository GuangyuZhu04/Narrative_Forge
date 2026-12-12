import React from 'react'

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string
  error?: string
}

export const Input: React.FC<InputProps> = ({
  label,
  error,
  className = '',
  ...props
}) => {
  const fieldId = React.useId()
  const id = props.id || fieldId
  return (
    <div className="space-y-1">
      {label && (
        <label htmlFor={id} className="block text-sm font-medium text-gray-700">{label}</label>
      )}
      <input
        className={`w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-cinnabar focus:border-transparent ${error ? 'border-red-500' : ''} ${className}`}
        {...props}
        id={id}
      />
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  )
}
